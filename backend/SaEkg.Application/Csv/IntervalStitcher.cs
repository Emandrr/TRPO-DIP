using SaEkg.Domain.Constants;
using SaEkg.Domain.Enums;

namespace SaEkg.Application.Csv;

public readonly record struct FragmentBounds(DateTime StartedAt, DateTime EndedAt);

public sealed record StitchPlan(
    DateTime StartedAt,
    DateTime EndedAt,
    long ShiftMs,
    CsvGapInfo? InsertedGap);

public static class IntervalStitcher
{
    public static bool TryPlan(FragmentBounds existing, FragmentBounds incoming, out StitchPlan plan, out string error)
    {
        plan = null!;
        error = string.Empty;

        if (incoming.EndedAt < incoming.StartedAt || existing.EndedAt < existing.StartedAt)
        {
            error = "Некорректные границы интервала.";
            return false;
        }

        if (incoming.StartedAt < existing.EndedAt)
        {
            error = "Фрагмент пересекается с уже загруженным интервалом.";
            return false;
        }

        var durationMs = (long)(incoming.EndedAt - existing.StartedAt).TotalMilliseconds + CsvValidationConstants.SampleIntervalMs;
        if (durationMs > CsvValidationConstants.MaxDurationMs)
        {
            error = "Склеенная запись длиннее 24 часов.";
            return false;
        }

        var shiftMs = (long)(incoming.StartedAt - existing.StartedAt).TotalMilliseconds;
        CsvGapInfo? gap = null;
        var holeMs = (long)(incoming.StartedAt - existing.EndedAt).TotalMilliseconds;
        if (holeMs > CsvValidationConstants.SampleIntervalMs)
        {
            var gapStart = (long)(existing.EndedAt - existing.StartedAt).TotalMilliseconds + CsvValidationConstants.SampleIntervalMs;
            gap = new CsvGapInfo(gapStart, shiftMs, GapReason.Gap);
        }

        plan = new StitchPlan(existing.StartedAt, incoming.EndedAt, shiftMs, gap);
        return true;
    }
}
