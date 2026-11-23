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


def ventricular_ms(ms_in_beat):
    sec = ms_in_beat / 1000.0
    return (
        gauss(sec, 0.040, 0.008, -0.18)
        + gauss(sec, 0.055, 0.007, 1.20)
        + gauss(sec, 0.075, 0.008, -0.32)
        + gauss(sec, 0.220, 0.040, 0.22)
    )


def f_wave(ms):
    return (
        0.055 * math.sin(ms / 22.0)
        + 0.040 * math.sin(ms / 13.0 + 0.8)
        + 0.025 * math.sin(ms / 31.0 + 2.1)
    )


def af_rr(index):
    wobble = math.sin(index * 2.3) * 0.55 + math.sin(index * 0.67) * 0.45
    return int(420 + (wobble + 1) * 0.5 * 620)


def write_af():
    seconds = 30
    step = 4
    count = int(seconds * 1000 / step)
    started = datetime(2026, 1, 2, 9, 0, 0)
    lines = ["timestamp,value,errors"]
    beat_index = 0
    beat_start = 0
    rr = af_rr(0)
    offset = 0
    for _ in range(count):
        while offset >= beat_start + rr:
            beat_start += rr
            beat_index += 1
            rr = af_rr(beat_index)
        mv = ventricular_ms(offset - beat_start) + f_wave(offset)
        adc = int(round(max(-5.0, min(5.0, mv)) * 1000))
        moment = started + timedelta(milliseconds=offset)
        lines.append(f"{stamp(moment)},{adc},NoError")
        offset += step
    (OUT / "10-atrial-fibrillation.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_flat():
    seconds = 20
    step = 4
    count = int(seconds * 1000 / step)
    started = datetime(2026, 1, 2, 10, 0, 0)
    lines = ["timestamp,value,errors"]
    offset = 0
    for _ in range(count):
        moment = started + timedelta(milliseconds=offset)
        lines.append(f"{stamp(moment)},0,NoError")
        offset += step
    (OUT / "11-flat-20s.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")


def format_ts(offset_ms):
    ms = offset_ms % 1000
    total_s = offset_ms // 1000
    second = total_s % 60
    total_m = total_s // 60
    minute = total_m % 60
    hour = 8 + total_m // 60
    return f"2026-01-01 {hour:02d}:{minute:02d}:{second:02d}.{ms:03d}"


def ecg_mv(ms_from_r):
    sec = ms_from_r / 1000.0
    return (
        gauss(sec, -0.160, 0.018, 0.16)
        + gauss(sec, -0.040, 0.008, -0.15)
        + gauss(sec, 0.000, 0.007, 1.10)
        + gauss(sec, 0.036, 0.008, -0.30)
        + gauss(sec, 0.200, 0.040, 0.28)
    )


def holter_rr(beat_ms):
    hour = beat_ms / 3_600_000
    if 2 <= hour < 2.4:
        bpm = 112
    elif 6 <= hour < 6.25:
        bpm = 46
    elif 9 <= hour < 9.15:
        bpm = 120
    elif hour < 4:
        bpm = 72
    else:
        bpm = 68
    bpm *= 1 + 0.03 * math.sin(beat_ms / 4000.0)
    return max(300, int(round(60000 / bpm / 4.0)) * 4)


def write_holter():
    path = OUT / "09-holter-12h.csv"
    step = 4
    count = 12 * 60 * 60 * 1000 // step
    total = count * step
    gap_at = 4 * 60 * 60 * 1000
    lo, hi = -320, 520
    table = [int(round(max(-5.0, min(5.0, ecg_mv(ms))) * 1000)) for ms in range(lo, hi, step)]

    beats = []
    cursor = 200
    while cursor < total + hi:
        beats.append(cursor)
        cursor += holter_rr(cursor)
        if beats[-1] < gap_at <= cursor:
            cursor += 200

    buf = []
    offset = 0
    gapped = False
    beat_index = 0
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write("timestamp,value,errors\n")
        for _ in range(count):
            if not gapped and offset >= gap_at:
                offset += 200
                gapped = True
            while beat_index + 1 < len(beats) and beats[beat_index + 1] < offset + lo:
                beat_index += 1
            adc = 0
            for index in range(beat_index, min(beat_index + 3, len(beats))):
                delta = offset - beats[index]
                if lo <= delta < hi:
                    adc += table[(delta - lo) // step]
            buf.append(f"{format_ts(offset)},{adc},NoError\n")
            if len(buf) >= 100_000:
                handle.write("".join(buf))
                buf.clear()
            offset += step
        if buf:
            handle.write("".join(buf))
    print(path, "bytes", path.stat().st_size, "beats", len(beats))


def main():
    write_trace("01-normal-72.csv", 10, 72)
    write_trace("02-tachy-120.csv", 10, 120)
    write_trace("03-brady-48.csv", 10, 48)
    write_trace("04-gap-40ms.csv", 10, 72, gap_after=(10, 40))
    write_trace("05-bad-value.csv", 10, 72, bad_index=5)
    write_trace("06-errors-31.csv", 10, 72, error_until=775)
    write_trace("07-short-4s.csv", 4, 72)
    write_trace("08-next-fragment.csv", 10, 72, started_at=datetime(2026, 1, 1, 8, 0, 10))
    write_af()
    write_flat()


if __name__ == "__main__":
    import sys

    if len(sys.argv) > 1 and sys.argv[1] == "holter":
        write_holter()
    else:
        main()
