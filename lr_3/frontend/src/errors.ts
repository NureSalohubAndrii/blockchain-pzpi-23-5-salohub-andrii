const ERROR_TRANSLATIONS: Array<[string, string]> = [
  ["ApplicantIsRestricted", "Користувач у карантині: подання або схвалення заявки заблоковано."],
  ["NotResourceOwner", "Недостатньо прав: лише власник цього ресурсу може виконати дію (NotResourceOwner)."],
  ["NotApplicant", "Скасувати заявку може лише її автор (NotApplicant)."],
  ["InvalidStateTransition", "Неприпустимий перехід стану заявки (InvalidStateTransition)."],
  ["RequestDeadlinePassed", "Термін дії заявки минув (RequestDeadlinePassed)."],
  ["ModelVersionNotRegistered", "Версія ML-моделі не зареєстрована у контракті."],
  ["InvalidTOTPProof", "Невалідний криптографічний підпис 2FA TOTP."],
  ["TOTPWindowExpired", "Часове вікно 2FA TOTP сплило — згенеруйте новий код."],
  ["ProofAlreadyUsed", "Цей 2FA TOTP доказ уже використано (захист від Replay-атаки)."],
  ["AccessControlUnauthorizedAccount", "Гаманець не має необхідної ролі в смарт-контракті."],
  ["ACTION_REJECTED", "Транзакцію скасовано користувачем у гаманці."],
  ["user rejected", "Транзакцію скасовано користувачем у гаманці."],
];

export function formatError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [needle, friendly] of ERROR_TRANSLATIONS) {
    if (raw.toLowerCase().includes(needle.toLowerCase())) {
      return friendly;
    }
  }
  return raw.length > 220 ? `${raw.slice(0, 220)}...` : raw;
}

export function shortHex(value: string, head = 10, tail = 6): string {
  if (!value || value.length <= head + tail + 2) return value || "—";
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}
