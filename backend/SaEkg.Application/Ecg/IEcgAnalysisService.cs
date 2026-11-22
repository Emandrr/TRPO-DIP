using SaEkg.Application.Analysis;

namespace SaEkg.Application.Ecg;

public interface IEcgAnalysisService
{
    Task AnalyzeRecordAsync(Guid recordId, bool useNeuralNetwork = false, CancellationToken cancellationToken = default);
    Task EnqueueAsync(Guid recordId, bool useNeuralNetwork = false, CancellationToken cancellationToken = default);
    Task ReanalyzeAsync(Guid recordId, bool useNeuralNetwork = false, CancellationToken cancellationToken = default);
}

public interface IEcgReportService
{
    Task<EcgReportDto?> GetReportAsync(Guid recordId, Guid userId, string role, CancellationToken cancellationToken = default);
    Task AcceptAsync(Guid recordId, Guid doctorId, string? comment, CancellationToken cancellationToken = default);
    Task RejectAsync(Guid recordId, Guid doctorId, string? comment, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<DownsampledPoint>> GetSignalAsync(
        Guid recordId,
        Guid userId,
        string role,
        long fromMs,
        long toMs,
        int maxPoints,
        CancellationToken cancellationToken = default);
}

public sealed record DiseaseScoreDto(string Code, string Title, double Probability);

public sealed record EcgReportDto(
    Guid Id,
    Guid RecordId,
    string Lead,
    string Status,
    DateTime StartedAt,
    DateTime EndedAt,
    double DurationSec,
    double UnusablePercent,
    AnalysisSummaryDto Summary,
    IReadOnlyList<EcgGapDto> Gaps,
    IReadOnlyList<EcgAnomalyDto> Anomalies,
    IReadOnlyList<DiseaseScoreDto> Predictions,
    MathematicalModel? Model);

public sealed record AnalysisSummaryDto(
    double? HrMean,
    double? HrMin,
    double? HrMax,
    double? RrMean,
    double? QtcMean,
    double? RAmpMean,
    int CyclesTotal,
    int CyclesUndetermined);

public sealed record EcgGapDto(long StartMs, long EndMs, string Reason);

public sealed record EcgAnomalyDto(
    Guid Id,
    string Code,
    string Title,
    long StartMs,
    long EndMs,
    double? ValueMin,
    double? ValueMax,
    string? Unit,
    string? Reference);
