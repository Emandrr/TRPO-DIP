namespace SaEkg.Application.Ecg;

public interface IEcgMarkService
{
    Task<IReadOnlyList<EcgMarkDto>> ListAsync(Guid recordId, Guid userId, string role, CancellationToken cancellationToken = default);
    Task<EcgMarkDto> CreateAsync(Guid recordId, Guid userId, string role, CreateEcgMarkRequest request, CancellationToken cancellationToken = default);
    Task DeleteAsync(Guid recordId, Guid markId, Guid userId, string role, CancellationToken cancellationToken = default);
}

public sealed record EcgMarkDto(
    Guid Id,
    Guid RecordId,
    long StartMs,
    long EndMs,
    string Label,
    string? Note,
    Guid AuthorId,
    DateTimeOffset CreatedAt);

public sealed record CreateEcgMarkRequest(long StartMs, long EndMs, string? Label, string? Note);
