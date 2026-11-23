using FluentAssertions;
using Xunit;
using SaEkg.Application.Ecg;
using SaEkg.Infrastructure.Pdf;

namespace SaEkg.Tests.Unit.Pdf;

public class EcgReportPdfTests
{
    [Fact]
    public void Render_writes_a_pdf_with_the_finding_layout()
    {
        var bytes = EcgReportPdf.Render(new EcgReportPdfDocument(
            "II",
            new DateTime(2026, 1, 1, 8, 0, 0),
            new DateTime(2026, 1, 1, 20, 0, 0),
            12 * 3600,
            72,
            [
                new EcgReportPdfFinding(
                    1,
                    "Тахикардия",
                    7_196_000,
                    8_646_000,
                    "112 уд/мин",
                    "60–100",
                    "112",
                    [])
            ]));

        System.Text.Encoding.ASCII.GetString(bytes.AsSpan(0, 4)).Should().Be("%PDF");
        EcgReportPdf.Stamp(7_196_000).Should().Be("01:59:56");
        EcgReportPdf.HeartRate(
            new EcgAnomalyDto(Guid.NewGuid(), "HR", "Тахикардия", 0, 1000, 110, 114, "уд/мин", "60–100"),
            72).Should().Be("114");
    }

    [Fact]
    public void Selected_keeps_only_the_requested_anomalies_in_time_order()
    {
        var later = new EcgAnomalyDto(Guid.NewGuid(), "PR", "Интервал PR", 5_000, 6_000, 200, 220, "мс", "120–200");
        var earlier = new EcgAnomalyDto(Guid.NewGuid(), "HR", "Тахикардия", 1_000, 2_000, 110, 114, "уд/мин", "60–100");
        var skipped = new EcgAnomalyDto(Guid.NewGuid(), "P_WAVE", "Зубец P", 7_000, 8_000, null, null, null, null);

        var picked = ImportantFindings.Selected([later, earlier, skipped], [later.Id, earlier.Id]);

        picked.Select(item => item.Id).Should().Equal(earlier.Id, later.Id);
    }
}
