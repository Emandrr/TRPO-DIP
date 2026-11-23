namespace SaEkg.Application.Ecg;

public interface IEcgReportPdfService
{
    Task<byte[]?> RenderAsync(
        Guid recordId,
        Guid userId,
        string role,
        IReadOnlyCollection<Guid>? anomalyIds,
        CancellationToken cancellationToken = default);
}

public sealed record EcgReportPdfDocument(
    string Lead,
    DateTime StartedAt,
    DateTime EndedAt,
    double DurationSec,
    double? HrMean,
    IReadOnlyList<EcgReportPdfFinding> Findings);

public sealed record EcgReportPdfFinding(
    int Number,
    string Title,
    long StartMs,
    long EndMs,
    string ValueText,
    string Reference,
    string HeartRate,
    IReadOnlyList<DownsampledPoint> Strip);
