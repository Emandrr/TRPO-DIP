namespace SaEkg.Domain.Entities;

public sealed class EcgMark
{
    public Guid Id { get; set; }
    public Guid RecordId { get; set; }
    public Guid AuthorId { get; set; }
    public long StartOffsetMs { get; set; }
    public long EndOffsetMs { get; set; }
    public string Label { get; set; } = string.Empty;
    public string? Note { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public EcgRecord Record { get; set; } = null!;
    public User Author { get; set; } = null!;
}
