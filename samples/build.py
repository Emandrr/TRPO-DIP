"""Write the demo ECG files in samples/."""

import math
from datetime import datetime, timedelta
from pathlib import Path

OUT = Path(__file__).resolve().parent
START = datetime(2026, 1, 1, 8, 0, 0)


def gauss(x, c, w, a):
    return a * math.exp(-((x - c) ** 2) / (2 * w * w))


def beat(phase):
    return (
        gauss(phase, 0.18, 0.025, 0.15)
        + gauss(phase, 0.37, 0.008, -0.12)
        + gauss(phase, 0.40, 0.009, 1.0)
        + gauss(phase, 0.43, 0.009, -0.25)
        + gauss(phase, 0.66, 0.05, 0.30)
    )


def stamp(moment):
    return moment.strftime("%Y-%m-%d %H:%M:%S.") + f"{moment.microsecond // 1000:03d}"


def write_trace(name, seconds, bpm, started_at=START, gap_after=None, error_until=0, bad_index=None):
    step = 4
    count = int(seconds * 1000 / step)
    rr = 60000.0 / bpm
    offset = 0
    lines = ["timestamp,value,errors"]
    for i in range(count):
        if gap_after is not None and i > 0 and i - 1 == gap_after[0]:
            offset += gap_after[1] - step
        moment = started_at + timedelta(milliseconds=offset)
        rr_ticks = int(rr)
        phase = (offset % rr_ticks) / rr
        adc = int(round(max(-5.0, min(5.0, beat(phase))) * 1000))
        if bad_index == i:
            adc = 5001
        mark = "Error" if i < error_until else "NoError"
        lines.append(f"{stamp(moment)},{adc},{mark}")
        offset += step
    (OUT / name).write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    write_trace("01-normal-72.csv", 10, 72)
    write_trace("02-tachy-120.csv", 10, 120)
    write_trace("03-brady-48.csv", 10, 48)
    write_trace("04-gap-40ms.csv", 10, 72, gap_after=(10, 40))
    write_trace("05-bad-value.csv", 10, 72, bad_index=5)
    write_trace("06-errors-31.csv", 10, 72, error_until=775)
    write_trace("07-short-4s.csv", 4, 72)
    write_trace("08-next-fragment.csv", 10, 72, started_at=datetime(2026, 1, 1, 8, 0, 10))


if __name__ == "__main__":
    main()
