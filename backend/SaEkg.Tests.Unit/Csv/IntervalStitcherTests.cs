using FluentAssertions;
using SaEkg.Application.Csv;
using SaEkg.Domain.Enums;
using Xunit;

namespace SaEkg.Tests.Unit.Csv;

public class IntervalStitcherTests
{
    [Fact]
    public void Stitches_two_fragments_shorter_than_a_day()
    {
        var first = new FragmentBounds(
            new DateTime(2026, 1, 1, 8, 0, 0),
            new DateTime(2026, 1, 1, 9, 0, 0));
        var second = new FragmentBounds(
            new DateTime(2026, 1, 1, 9, 30, 0),
            new DateTime(2026, 1, 1, 10, 0, 0));

        var ok = IntervalStitcher.TryPlan(first, second, out var plan, out var error);

        ok.Should().BeTrue(error);
        plan.ShiftMs.Should().Be(90 * 60 * 1000);
        plan.EndedAt.Should().Be(second.EndedAt);
        plan.InsertedGap.Should().NotBeNull();
        plan.InsertedGap!.Reason.Should().Be(GapReason.Gap);
        plan.InsertedGap.EndOffsetMs.Should().BeGreaterThan(plan.InsertedGap.StartOffsetMs);
    }

    [Fact]
    public void Rejects_overlap()
    {
        var first = new FragmentBounds(
            new DateTime(2026, 1, 1, 8, 0, 0),
            new DateTime(2026, 1, 1, 10, 0, 0));
        var second = new FragmentBounds(
            new DateTime(2026, 1, 1, 9, 0, 0),
            new DateTime(2026, 1, 1, 11, 0, 0));

        var ok = IntervalStitcher.TryPlan(first, second, out _, out var error);

        ok.Should().BeFalse();
        error.Should().Contain("пересекается");
    }

    [Fact]
    public void Rejects_combined_duration_over_24_hours()
    {
        var first = new FragmentBounds(
            new DateTime(2026, 1, 1, 0, 0, 0),
            new DateTime(2026, 1, 1, 20, 0, 0));
        var second = new FragmentBounds(
            new DateTime(2026, 1, 2, 0, 30, 0),
            new DateTime(2026, 1, 2, 6, 0, 0));

        var ok = IntervalStitcher.TryPlan(first, second, out _, out var error);

        ok.Should().BeFalse();
        error.Should().Contain("24");
    }
}
