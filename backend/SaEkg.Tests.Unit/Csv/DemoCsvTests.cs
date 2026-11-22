using FluentAssertions;
using SaEkg.Application.Analysis;
using SaEkg.Application.Csv;
using SaEkg.Application.Ecg;
using SaEkg.Domain.Enums;
using Xunit;

namespace SaEkg.Tests.Unit.Csv;

public class DemoCsvTests
{
    [Fact]
    public async Task Normal_recording_is_accepted_with_a_normal_rate()
    {
        var (validation, analysis) = await ReadAsync("01-normal-72.csv");
        validation.Ok.Should().BeTrue(validation.Message);
        validation.SampleCount.Should().Be(2500);
        analysis.Summary.HrMean.Should().BeInRange(65, 80);
        analysis.Anomalies.Should().NotContain(a => a.IndicatorCode == "HR");
    }

    [Fact]
    public async Task Fast_recording_is_tachycardia()
    {
        var (validation, analysis) = await ReadAsync("02-tachy-120.csv");
        validation.Ok.Should().BeTrue(validation.Message);
        analysis.Summary.HrMean.Should().BeGreaterThan(100);
        analysis.Anomalies.Should().Contain(a => a.IndicatorCode == "HR" && a.Direction == AnomalyDirection.High);
    }

    [Fact]
    public async Task Slow_recording_is_bradycardia()
    {
        var (validation, analysis) = await ReadAsync("03-brady-48.csv");
        validation.Ok.Should().BeTrue(validation.Message);
        analysis.Summary.HrMean.Should().BeLessThan(60);
        analysis.Anomalies.Should().Contain(a => a.IndicatorCode == "HR" && a.Direction == AnomalyDirection.Low);
    }

    [Fact]
    public void Gap_is_kept_and_the_file_is_accepted()
    {
        var validation = Validate("04-gap-40ms.csv");
        validation.Ok.Should().BeTrue(validation.Message);
        validation.SampleCount.Should().Be(2500);
        validation.Gaps.Should().Contain(g => g.Reason == "Gap");
    }

    [Fact]
    public void Value_above_5000_fails_check_5_on_line_7()
    {
        var validation = Validate("05-bad-value.csv");
        validation.Ok.Should().BeFalse();
        validation.FailedCheck.Should().Be(5);
        validation.Line.Should().Be(7);
    }

    [Fact]
    public void Thirty_one_percent_errors_fail_check_12()
    {
        var validation = Validate("06-errors-31.csv");
        validation.Ok.Should().BeFalse();
        validation.FailedCheck.Should().Be(12);
        validation.Line.Should().BeNull();
    }

    [Fact]
    public void Four_seconds_fail_check_11()
    {
        var validation = Validate("07-short-4s.csv");
        validation.Ok.Should().BeFalse();
        validation.FailedCheck.Should().Be(11);
    }

    [Fact]
    public void Continuation_starts_ten_seconds_later()
    {
        var first = Validate("01-normal-72.csv");
        var next = Validate("08-next-fragment.csv");
        first.Ok.Should().BeTrue(first.Message);
        next.Ok.Should().BeTrue(next.Message);
        next.StartedAt.Should().Be(new DateTime(2026, 1, 1, 8, 0, 10));
        next.StartedAt.Should().BeOnOrAfter(first.EndedAt!.Value);
    }

    private static async Task<(CsvValidationResult Validation, AnalysisResult Analysis)> ReadAsync(string name)
    {
        var validation = Validate(name);
        var raw = new List<RawSamplePoint>();
        await using var stream = File.OpenRead(Path.Combine(Dir(), name));
        await foreach (var batch in CsvSampleReader.ReadRawBatchesAsync(stream))
        {
            raw.AddRange(batch);
        }

        return (validation, EcgAnalyzer.Analyze(raw, validation.Gaps, Sex.Male));
    }

    private static CsvValidationResult Validate(string name)
    {
        using var stream = File.OpenRead(Path.Combine(Dir(), name));
        return new CsvValidator().Validate(stream, name);
    }

    private static string Dir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "samples");
            if (File.Exists(Path.Combine(candidate, "01-normal-72.csv")))
            {
                return candidate;
            }

            dir = dir.Parent;
        }

        throw new DirectoryNotFoundException("samples");
    }
}
