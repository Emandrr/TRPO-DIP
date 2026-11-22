using Microsoft.EntityFrameworkCore;
using SaEkg.Application.Ecg;
using SaEkg.Domain.Entities;
using SaEkg.Domain.Enums;
using SaEkg.Infrastructure.Persistence;

namespace SaEkg.Infrastructure.Services;

public sealed class EcgMarkService(SaEkgDbContext db) : IEcgMarkService
{
    public async Task<IReadOnlyList<EcgMarkDto>> ListAsync(
        Guid recordId,
        Guid userId,
        string role,
        CancellationToken cancellationToken = default)
    {
        var record = await FindRecordAsync(recordId, cancellationToken);
        if (record is null)
        {
            return role == UserRole.Doctor
                ? throw new EcgUploadException("NOT_FOUND", "Запись не найдена.")
                : Array.Empty<EcgMarkDto>();
        }

        if (!await CanSeeAsync(record, userId, role, cancellationToken))
        {
            return role == UserRole.Doctor
                ? throw new EcgUploadException("FORBIDDEN", "Нет доступа к записи.")
                : Array.Empty<EcgMarkDto>();
        }

        return await db.EcgMarks.AsNoTracking()
            .Where(x => x.RecordId == recordId)
            .OrderBy(x => x.StartOffsetMs)
            .Select(x => new EcgMarkDto(x.Id, x.RecordId, x.StartOffsetMs, x.EndOffsetMs, x.Label, x.Note, x.AuthorId, x.CreatedAt))
            .ToListAsync(cancellationToken);
    }

    public async Task<EcgMarkDto> CreateAsync(
        Guid recordId,
        Guid userId,
        string role,
        CreateEcgMarkRequest request,
        CancellationToken cancellationToken = default)
    {
        var record = await FindRecordAsync(recordId, cancellationToken)
            ?? throw new EcgUploadException("NOT_FOUND", "Запись не найдена.");
        if (!await CanSeeAsync(record, userId, role, cancellationToken))
        {
            throw new EcgUploadException(
                role == UserRole.Doctor ? "FORBIDDEN" : "NOT_FOUND",
                role == UserRole.Doctor ? "Нет доступа к записи." : "Запись не найдена.");
        }

        var label = request.Label?.Trim() ?? string.Empty;
        if (label.Length is < 1 or > 80)
        {
            throw new EcgUploadException("VALIDATION_ERROR", "Укажите название пометки, до 80 символов.");
        }

        var note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note.Trim();
        if (note is { Length: > 400 })
        {
            throw new EcgUploadException("VALIDATION_ERROR", "Комментарий длиннее 400 символов.");
        }

        if (request.StartMs < 0 || request.EndMs <= request.StartMs)
        {
            throw new EcgUploadException("VALIDATION_ERROR", "Интервал пометки задан неверно.");
        }

        var durationMs = (long)(record.EndedAt - record.StartedAt).TotalMilliseconds + 4;
        if (request.EndMs > durationMs + 1000)
        {
            throw new EcgUploadException("VALIDATION_ERROR", "Пометка выходит за пределы записи.");
        }

        var mark = new EcgMark
        {
            Id = Guid.NewGuid(),
            RecordId = recordId,
            AuthorId = userId,
            StartOffsetMs = request.StartMs,
            EndOffsetMs = request.EndMs,
            Label = label,
            Note = note,
            CreatedAt = DateTimeOffset.UtcNow
        };
        db.EcgMarks.Add(mark);
        await db.SaveChangesAsync(cancellationToken);
        return new EcgMarkDto(mark.Id, mark.RecordId, mark.StartOffsetMs, mark.EndOffsetMs, mark.Label, mark.Note, mark.AuthorId, mark.CreatedAt);
    }

    public async Task DeleteAsync(
        Guid recordId,
        Guid markId,
        Guid userId,
        string role,
        CancellationToken cancellationToken = default)
    {
        var record = await FindRecordAsync(recordId, cancellationToken)
            ?? throw new EcgUploadException("NOT_FOUND", "Запись не найдена.");
        if (!await CanSeeAsync(record, userId, role, cancellationToken))
        {
            throw new EcgUploadException(
                role == UserRole.Doctor ? "FORBIDDEN" : "NOT_FOUND",
                role == UserRole.Doctor ? "Нет доступа к записи." : "Запись не найдена.");
        }

        var mark = await db.EcgMarks.FirstOrDefaultAsync(x => x.Id == markId && x.RecordId == recordId, cancellationToken)
            ?? throw new EcgUploadException("NOT_FOUND", "Пометка не найдена.");
        if (mark.AuthorId != userId && role != UserRole.Doctor && role != UserRole.Admin)
        {
            throw new EcgUploadException("FORBIDDEN", "Чужую пометку удалить нельзя.");
        }

        db.EcgMarks.Remove(mark);
        await db.SaveChangesAsync(cancellationToken);
    }

    private Task<EcgRecord?> FindRecordAsync(Guid recordId, CancellationToken cancellationToken) =>
        db.EcgRecords.AsNoTracking()
            .Include(x => x.AnalysisReport)
            .FirstOrDefaultAsync(x => x.Id == recordId, cancellationToken);

    private async Task<bool> CanSeeAsync(EcgRecord record, Guid userId, string role, CancellationToken cancellationToken)
    {
        if (role == UserRole.Admin)
        {
            return true;
        }

        if (role == UserRole.Patient)
        {
            return record.PatientId == userId && record.AnalysisReport?.Status == ReportStatus.Accepted;
        }

        if (role == UserRole.Doctor)
        {
            return await db.DoctorPatients.AnyAsync(
                x => x.DoctorId == userId && x.PatientId == record.PatientId,
                cancellationToken);
        }

        return false;
    }
}
