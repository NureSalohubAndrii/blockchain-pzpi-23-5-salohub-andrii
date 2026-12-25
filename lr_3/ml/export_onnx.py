import hashlib
import json
import time
from pathlib import Path

import joblib
import numpy as np
from eth_utils import keccak
from skl2onnx import convert_sklearn
from skl2onnx.common.data_types import FloatTensorType
import onnxruntime as ort

BASE_DIR = Path(__file__).resolve().parent
ARTIFACTS_DIR = BASE_DIR / "artifacts"


def file_hashes(path: Path) -> dict:
    data = path.read_bytes()
    return {
        "file": path.name,
        "size_bytes": len(data),
        "sha256": "0x" + hashlib.sha256(data).hexdigest(),
        "keccak256": "0x" + keccak(data).hex(),
    }


def save_onnx(model, path: Path) -> None:
    # skl2onnx складає opset_import із множини, тому порядок записів між запусками різний.
    # Сортуємо його, щоб однакова модель завжди давала однаковий файл і хеш.
    opsets = sorted(((o.domain, o.version) for o in model.opset_import))
    del model.opset_import[:]
    for domain, version in opsets:
        entry = model.opset_import.add()
        entry.domain, entry.version = domain, version
    path.write_bytes(model.SerializeToString(deterministic=True))


def onnx_latency_ms(session, name: str, row: np.ndarray, repeats: int = 2000) -> float:
    session.run(None, {name: row})
    start = time.perf_counter()
    for _ in range(repeats):
        session.run(None, {name: row})
    return round((time.perf_counter() - start) * 1000.0 / repeats, 4)


def export_all() -> dict:
    # Ім'я графа задано явно: інакше skl2onnx додає випадкове, і хеш файлу щоразу змінюється
    acc = joblib.load(ARTIFACTS_DIR / "access_model.joblib")
    acc_model = acc["model"]
    encoder = acc["encoder"]
    n_features = len(acc["feature_names"])

    onx_acc = convert_sklearn(
        acc_model,
        name="access_model",
        initial_types=[("float_input", FloatTensorType([None, n_features]))],
        options={id(acc_model): {"zipmap": False}},
    )
    acc_onnx_path = ARTIFACTS_DIR / "access_model.onnx"
    save_onnx(onx_acc, acc_onnx_path)

    sess_acc = ort.InferenceSession(str(acc_onnx_path))
    # Порівняння на багатьох заявках з однаковими 32-бітними ознаками, інакше різницю дає округлення входу
    x_check = np.array(acc["reference_matrix_sample"], dtype=np.float32)
    x_sample = x_check[:1]
    ort_probs = sess_acc.run(None, {"float_input": x_check})[1]
    sk_probs = acc_model.predict_proba(x_check.astype(np.float64))
    max_diff = float(np.max(np.abs(ort_probs - sk_probs)))
    assert max_diff < 1e-5, f"Access ONNX mismatch: {max_diff}"

    te_maps_str = {col: {str(k): float(v) for k, v in mp.items()} for col, mp in encoder.te_maps.items()}
    freq_maps_str = {col: {str(k): float(v) for k, v in mp.items()} for col, mp in encoder.freq_maps.items()}

    access_meta = {
        "model_family": acc["model_family"],
        "threshold": float(acc["threshold"]),
        "global_mean": float(encoder.global_mean),
        "all_cols": list(encoder.all_cols),
        "feature_names": list(encoder.feature_names),
        "train_means": [float(v) for v in encoder.train_means],
        "te_maps": te_maps_str,
        "freq_maps": freq_maps_str,
        "reference_scores": [float(v) for v in acc["reference_scores"]],
        "reference_matrix_sample": [[float(x) for x in row] for row in acc["reference_matrix_sample"]],
    }
    (ARTIFACTS_DIR / "access_encoder.json").write_text(json.dumps(access_meta), encoding="utf-8")

    anm = joblib.load(ARTIFACTS_DIR / "anomaly_model.joblib")
    anm_model = anm["model"]
    onx_anm = convert_sklearn(
        anm_model,
        name="anomaly_model",
        initial_types=[("float_input", FloatTensorType([None, len(anm["features"])]))],
        target_opset={"": 17, "ai.onnx.ml": 3},
    )
    anm_onnx_path = ARTIFACTS_DIR / "anomaly_model.onnx"
    save_onnx(onx_anm, anm_onnx_path)

    from ml.anomaly import SESSION_FEATURES, generate_telemetry_dataset

    df_tel = generate_telemetry_dataset(seed=42)
    train_tel = df_tel.iloc[: int(len(df_tel) * 0.85)][SESSION_FEATURES].values.astype(np.float32)
    sess_anm = ort.InferenceSession(str(anm_onnx_path))
    anm_out = sess_anm.run(None, {"float_input": train_tel})
    raw_neg_decision = -anm_out[1].reshape(-1)

    anomaly_meta = {
        "features": list(anm["features"]),
        "score_min": float(np.percentile(raw_neg_decision, 1)),
        "score_max": float(np.percentile(raw_neg_decision, 99.5)),
        "feature_means": {k: float(v) for k, v in anm["feature_means"].items()},
        "metrics": anm["metrics"],
    }
    (ARTIFACTS_DIR / "anomaly_meta.json").write_text(json.dumps(anomaly_meta, indent=2), encoding="utf-8")

    hashes = {
        "access_model": file_hashes(acc_onnx_path),
        "anomaly_model": file_hashes(anm_onnx_path),
    }
    (ARTIFACTS_DIR / "model_hashes.json").write_text(json.dumps(hashes, indent=2), encoding="utf-8")

    metrics_path = ARTIFACTS_DIR / "metrics_summary.json"
    if metrics_path.exists():
        ms = json.loads(metrics_path.read_text(encoding="utf-8"))
        ms["model_hashes"] = hashes
        ms["onnx"] = {"max_diff": max_diff, "access_latency_ms": onnx_latency_ms(sess_acc, "float_input", x_sample), "anomaly_latency_ms": onnx_latency_ms(sess_anm, "float_input", train_tel[:1])}
        metrics_path.write_text(json.dumps(ms, indent=2), encoding="utf-8")

    return {"max_diff": max_diff, "hashes": hashes}


if __name__ == "__main__":
    res = export_all()
    print("ONNX EXPORT OK:", res)
