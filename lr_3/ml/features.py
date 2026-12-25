import numpy as np
import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold

BASE_FEATURES = [
    "RESOURCE",
    "MGR_ID",
    "ROLE_ROLLUP_1",
    "ROLE_ROLLUP_2",
    "ROLE_DEPTNAME",
    "ROLE_TITLE",
    "ROLE_FAMILY_DESC",
    "ROLE_FAMILY",
    "ROLE_CODE",
]

INTERACTION_PAIRS = [
    ("RESOURCE", "ROLE_TITLE"),
    ("ROLE_DEPTNAME", "ROLE_TITLE"),
    ("MGR_ID", "RESOURCE"),
]


def add_interaction_columns(df: pd.DataFrame) -> pd.DataFrame:
    out = df[BASE_FEATURES].fillna(-1).astype(int).copy()
    for col_a, col_b in INTERACTION_PAIRS:
        name = f"{col_a}__{col_b}"
        out[name] = out[col_a].astype(str) + "_" + out[col_b].astype(str)
    return out


def make_group_splits(df: pd.DataFrame, seed: int = 42):
    groups = df["MGR_ID"].values
    y = df["target"].values

    outer_cv = StratifiedGroupKFold(n_splits=6, shuffle=True, random_state=seed)
    train_val_idx, test_idx = next(outer_cv.split(df, y, groups))
    train_val_df = df.iloc[train_val_idx].reset_index(drop=True)
    test_df = df.iloc[test_idx].reset_index(drop=True)

    inner_cv = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed)
    train_idx, val_idx = next(
        inner_cv.split(train_val_df, train_val_df["target"].values, train_val_df["MGR_ID"].values)
    )
    train_df = train_val_df.iloc[train_idx].reset_index(drop=True)
    val_df = train_val_df.iloc[val_idx].reset_index(drop=True)

    train_mgrs = set(train_df["MGR_ID"].unique())
    val_mgrs = set(val_df["MGR_ID"].unique())
    test_mgrs = set(test_df["MGR_ID"].unique())

    assert len(train_mgrs & val_mgrs) == 0
    assert len(train_mgrs & test_mgrs) == 0
    assert len(val_mgrs & test_mgrs) == 0

    return train_df, val_df, test_df


class AccessFeatureEncoder:
    def __init__(self, smoothing: float = 10.0, n_splits: int = 5, seed: int = 42):
        self.smoothing = smoothing
        self.n_splits = n_splits
        self.seed = seed
        self.global_mean = 0.5
        self.te_maps = {}
        self.freq_maps = {}
        self.all_cols = []
        self.feature_names = []
        self.train_means = None
        self.known_resources = set()
        self.known_managers = set()

    def _fit_target_map(self, series: pd.Series, y: pd.Series) -> dict:
        stats = y.groupby(series).agg(["count", "mean"])
        smooth = (stats["count"] * stats["mean"] + self.smoothing * self.global_mean) / (
            stats["count"] + self.smoothing
        )
        return smooth.to_dict()

    def fit_transform(self, df: pd.DataFrame, y: pd.Series) -> np.ndarray:
        work = add_interaction_columns(df)
        y_series = pd.Series(np.asarray(y, dtype=float), index=work.index)
        self.all_cols = list(work.columns)
        self.global_mean = float(y_series.mean())
        self.known_resources = set(work["RESOURCE"].unique().tolist())
        self.known_managers = set(work["MGR_ID"].unique().tolist())

        total = float(len(work))
        self.freq_maps = {}
        self.te_maps = {}
        for col in self.all_cols:
            counts = work[col].value_counts()
            self.freq_maps[col] = (counts / total).to_dict()
            self.te_maps[col] = self._fit_target_map(work[col], y_series)

        cv = StratifiedGroupKFold(n_splits=self.n_splits, shuffle=True, random_state=self.seed)
        oof_te = {col: np.full(len(work), self.global_mean, dtype=float) for col in self.all_cols}

        for tr_i, va_i in cv.split(work, y_series.astype(int), work["MGR_ID"].values):
            for col in self.all_cols:
                fold_map = self._fit_target_map(work[col].iloc[tr_i], y_series.iloc[tr_i])
                oof_te[col][va_i] = work[col].iloc[va_i].map(fold_map).fillna(self.global_mean).values

        cols_out = []
        names = []
        for col in self.all_cols:
            cols_out.append(oof_te[col])
            names.append(f"{col}_te")
            freq_vals = work[col].map(self.freq_maps[col]).fillna(0.0).values.astype(float)
            cols_out.append(freq_vals)
            names.append(f"{col}_freq")

        self.feature_names = names
        matrix = np.column_stack(cols_out)
        self.train_means = matrix.mean(axis=0)
        return matrix

    def transform(self, df: pd.DataFrame) -> np.ndarray:
        work = add_interaction_columns(df)
        cols_out = []
        for col in self.all_cols:
            te_vals = work[col].map(self.te_maps[col]).fillna(self.global_mean).values.astype(float)
            freq_vals = work[col].map(self.freq_maps[col]).fillna(0.0).values.astype(float)
            cols_out.append(te_vals)
            cols_out.append(freq_vals)
        return np.column_stack(cols_out)
