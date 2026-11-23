using SaEkg.Application.Ecg;

namespace SaEkg.Infrastructure.Pdf;

public sealed class EcgReportPdfService(IEcgReportService reports) : IEcgReportPdfService
{
    public async Task<byte[]?> RenderAsync(
        Guid recordId,
        Guid userId,
        string role,
        IReadOnlyCollection<Guid>? anomalyIds,
        CancellationToken cancellationToken = default)
    {
        var report = await reports.GetReportAsync(recordId, userId, role, cancellationToken);
        if (report is null)
        {
            return null;
        }

        var picked = anomalyIds is null
            ? ImportantFindings.Pick(report.Anomalies)
            : ImportantFindings.Selected(report.Anomalies, anomalyIds);
        var findings = new List<EcgReportPdfFinding>(picked.Count);
        var number = 1;
        foreach (var item in picked)
        {
            var from = Math.Max(0, item.StartMs);
            var durationMs = (long)Math.Round(report.DurationSec * 1000);
            var to = Math.Min(durationMs, from + 10_000);
            if (to <= from)
            {
                to = from + 4;
            }

            var strip = await reports.GetSignalAsync(recordId, userId, role, from, to, 500, cancellationToken);
            findings.Add(new EcgReportPdfFinding(
                number,
                item.Title,
                item.StartMs,
                item.EndMs,
                EcgReportPdf.ValueText(item),
                item.Reference ?? "",
                EcgReportPdf.HeartRate(item, report.Summary.HrMean),
                strip));
            number++;
        }

        return EcgReportPdf.Render(new EcgReportPdfDocument(
            report.Lead,
            report.StartedAt,
            report.EndedAt,
            report.DurationSec,
            report.Summary.HrMean,
            findings));
    }
}
