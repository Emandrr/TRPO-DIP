"""Train a multi-label ECG disease network and export its weights.

Features match the C# analyzer, in this order:
  (heart rate - 80) / 40
  (QTc - 430) / 50
  pause flag
  ST amplitude in mV / 0.15

Labels are independent: sinus tachycardia, sinus bradycardia, long QTc, ST deviation.
A one-hidden-layer MLP is trained with Adam on binary cross-entropy.
A one-versus-rest logistic regression is trained on the same split for comparison.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL_PATH = ROOT / "backend" / "SaEkg.Application" / "Analysis" / "disease-model.json"
METRICS_PATH = Path(__file__).resolve().parent / "training-metrics.json"

LABELS = [
    {"code": "SINUS_TACH", "title": "Синусовая тахикардия"},
    {"code": "SINUS_BRADY", "title": "Синусовая брадикардия"},
    {"code": "LONG_QTC", "title": "Удлинённый QTc"},
    {"code": "ST_DEVIATION", "title": "Отклонение ST"},
]

HIDDEN = 16
SEED = 7


def sample(rng: np.random.Generator, n: int) -> tuple[np.ndarray, np.ndarray]:
    kind = rng.integers(0, 5, size=n)
    hr = np.where(
        kind == 1,
        rng.normal(128, 14, n),
        np.where(kind == 2, rng.normal(46, 6, n), rng.normal(76, 8, n)),
    )
    qtc = np.where(kind == 3, rng.normal(505, 22, n), rng.normal(410, 16, n))
    st = np.where(
        kind == 4,
        rng.choice(np.array([-1.0, 1.0]), n) * rng.uniform(0.12, 0.30, n),
        rng.normal(0.0, 0.025, n),
    )
    mix = rng.random(n) < 0.18
    hr = np.where(mix & (kind == 3), rng.normal(132, 10, n), hr)
    qtc = np.where(mix & (kind == 1), rng.normal(515, 16, n), qtc)
    hr = np.clip(hr, 32, 180)
    qtc = np.clip(qtc, 300, 640)
    st = np.clip(st, -0.45, 0.45)
    pause = (rng.random(n) < np.where(hr < 55, 0.4, 0.06)).astype(np.float64)

    labels = np.column_stack(
        [
            hr >= 100.0,
            hr <= 60.0,
            qtc >= 460.0,
            np.abs(st) >= 0.1,
        ]
    ).astype(np.float64)

    hr_obs = hr + rng.normal(0.0, 1.2, n)
    qtc_obs = qtc + rng.normal(0.0, 3.0, n)
    st_obs = st + rng.normal(0.0, 0.004, n)
    features = np.column_stack(
        [
            (hr_obs - 80.0) / 40.0,
            (qtc_obs - 430.0) / 50.0,
            pause,
            st_obs / 0.15,
        ]
    )
    return features, labels


def sigmoid(x: np.ndarray) -> np.ndarray:
    out = np.empty_like(x, dtype=np.float64)
    pos = x >= 0
    out[pos] = 1.0 / (1.0 + np.exp(-x[pos]))
    exp_x = np.exp(x[~pos])
    out[~pos] = exp_x / (1.0 + exp_x)
    return out


def bce(pred: np.ndarray, target: np.ndarray, weight: np.ndarray) -> float:
    eps = 1e-8
    p = np.clip(pred, eps, 1.0 - eps)
    loss = -(target * np.log(p) + (1.0 - target) * np.log(1.0 - p))
    return float(np.mean(loss * weight))


def train_mlp(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_val: np.ndarray,
    y_val: np.ndarray,
    rng: np.random.Generator,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float]:
    n_in = x_train.shape[1]
    n_out = y_train.shape[1]
    wh = rng.normal(0.0, 0.4, size=(HIDDEN, n_in))
    bh = np.zeros(HIDDEN)
    wo = rng.normal(0.0, 0.4, size=(n_out, HIDDEN))
    bo = np.zeros(n_out)
    moments = [np.zeros_like(p) for p in (wh, bh, wo, bo)]
    velocities = [np.zeros_like(p) for p in (wh, bh, wo, bo)]

    pos_rate = np.clip(y_train.mean(axis=0), 0.05, 0.95)
    class_weight = np.vstack([(1.0 - pos_rate) / pos_rate, np.ones_like(pos_rate)])
    lr = 0.02
    best = (wh.copy(), bh.copy(), wo.copy(), bo.copy(), np.inf)
    step = 0
    batch = 256
    patience = 0

    for _epoch in range(80):
        order = rng.permutation(x_train.shape[0])
        for start in range(0, x_train.shape[0], batch):
            idx = order[start : start + batch]
            xb = x_train[idx]
            yb = y_train[idx]
            hidden = sigmoid(xb @ wh.T + bh)
            pred = sigmoid(hidden @ wo.T + bo)
            sample_weight = np.where(yb > 0.5, class_weight[0], class_weight[1])
            dz_out = (pred - yb) * sample_weight / xb.shape[0]
            dwo = dz_out.T @ hidden
            dbo = dz_out.sum(axis=0)
            dh = dz_out @ wo
            dz_h = dh * hidden * (1.0 - hidden)
            dwh = dz_h.T @ xb
            dbh = dz_h.sum(axis=0)
            step += 1
            for param, grad, moment, velocity in zip(
                (wh, bh, wo, bo),
                (dwh, dbh, dwo, dbo),
                moments,
                velocities,
                strict=True,
            ):
                moment[:] = 0.9 * moment + 0.1 * grad
                velocity[:] = 0.999 * velocity + 0.001 * (grad * grad)
                moment_hat = moment / (1.0 - 0.9**step)
                velocity_hat = velocity / (1.0 - 0.999**step)
                param -= lr * moment_hat / (np.sqrt(velocity_hat) + 1e-8)

        val_hidden = sigmoid(x_val @ wh.T + bh)
        val_pred = sigmoid(val_hidden @ wo.T + bo)
        val_weight = np.where(y_val > 0.5, class_weight[0], class_weight[1])
        loss = bce(val_pred, y_val, val_weight)
        if loss < best[4] - 1e-4:
            best = (wh.copy(), bh.copy(), wo.copy(), bo.copy(), loss)
            patience = 0
        else:
            patience += 1
            if patience >= 8:
                break

    return best


def train_logistic(x_train: np.ndarray, y_train: np.ndarray, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    x_bias = np.column_stack([x_train, np.ones(x_train.shape[0])])
    weights = np.zeros((y_train.shape[1], x_bias.shape[1]))
    for label in range(y_train.shape[1]):
        w = rng.normal(0.0, 0.01, size=x_bias.shape[1])
        target = y_train[:, label]
        for _ in range(400):
            pred = sigmoid(x_bias @ w)
            grad = x_bias.T @ (pred - target) / x_train.shape[0]
            w -= 0.2 * grad
        weights[label] = w
    return weights[:, :-1], weights[:, -1]


def accuracy(pred: np.ndarray, target: np.ndarray) -> float:
    return float(np.mean((pred >= 0.5) == (target >= 0.5)))


def forward(wh: np.ndarray, bh: np.ndarray, wo: np.ndarray, bo: np.ndarray, features: np.ndarray) -> np.ndarray:
    hidden = sigmoid(features @ wh.T + bh)
    return sigmoid(hidden @ wo.T + bo)


def probe_matrix() -> np.ndarray:
    rows = [
        features(140, 420, 0, 0),
        features(42, 420, 0, 0),
        features(75, 520, 0, 0),
        features(75, 420, 0, 0.2),
        features(75, 400, 0, 0),
    ]
    return np.array(rows, dtype=np.float64)


def features(hr: float, qtc: float, pause: float, st: float) -> list[float]:
    return [(hr - 80.0) / 40.0, (qtc - 430.0) / 50.0, pause, st / 0.15]


def main() -> None:
    rng = np.random.default_rng(SEED)
    x, y = sample(rng, 16000)
    perm = rng.permutation(x.shape[0])
    x, y = x[perm], y[perm]
    n_train = 11200
    n_val = 2400
    x_train, y_train = x[:n_train], y[:n_train]
    x_val, y_val = x[n_train : n_train + n_val], y[n_train : n_train + n_val]
    x_test, y_test = x[n_train + n_val :], y[n_train + n_val :]

    wh, bh, wo, bo, val_loss = train_mlp(x_train, y_train, x_val, y_val, rng)
    test_pred = forward(wh, bh, wo, bo, x_test)
    mlp_acc = accuracy(test_pred, y_test)

    log_w, log_b = train_logistic(x_train, y_train, rng)
    log_pred = sigmoid(x_test @ log_w.T + log_b)
    log_acc = accuracy(log_pred, y_test)

    probes = probe_matrix()
    probe_pred = forward(wh, bh, wo, bo, probes)
    expected = [
        (0, 0.5),
        (1, 0.5),
        (2, 0.5),
        (3, 0.5),
    ]
    for row, (label, minimum) in enumerate(expected):
        score = float(probe_pred[row, label])
        if score <= minimum:
            raise SystemExit(f"Probe {row} label {label} scored {score:.4f}, expected above {minimum}")
    if float(probe_pred[1, 1]) <= float(probe_pred[1, 0]):
        raise SystemExit("Bradycardia probe did not outrank tachycardia")
    if float(probe_pred[2, 2]) <= float(probe_pred[4, 2]):
        raise SystemExit("Long QTc probe did not outrank a normal QTc")
    if mlp_acc < 0.9:
        raise SystemExit(f"MLP test accuracy {mlp_acc:.3f} is below 0.9")

    payload = {
        "hiddenWeights": wh.tolist(),
        "hiddenBias": bh.tolist(),
        "outputWeights": wo.tolist(),
        "outputBias": bo.tolist(),
        "labels": LABELS,
    }
    MODEL_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    metrics = {
        "samples": int(x.shape[0]),
        "hiddenUnits": HIDDEN,
        "mlpValidationLoss": val_loss,
        "mlpTestAccuracy": mlp_acc,
        "logisticTestAccuracy": log_acc,
        "labelAccuracy": {
            LABELS[i]["code"]: float(np.mean((test_pred[:, i] >= 0.5) == (y_test[:, i] >= 0.5)))
            for i in range(len(LABELS))
        },
        "probes": probe_pred.round(6).tolist(),
    }
    METRICS_PATH.write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
