using FluentAssertions;
using SaEkg.Application.Analysis;
using Xunit;

namespace SaEkg.Tests.Unit.Analysis;

public class CardiacMathTests
{
    [Fact]
    public void Steady_normal_rhythm_stays_in_normal()
    {
        var peaks = Peaks(800, 12);
        var model = CardiacMath.Evaluate(peaks, []);
        var normal = model.Rhythm.Transitions[1][1];
        normal.Should().BeGreaterThan(0.8);
        model.Rhythm.Stationary[1].Should().BeGreaterThan(model.Rhythm.Stationary[0]);
        model.Rhythm.Stationary[1].Should().BeGreaterThan(model.Rhythm.Stationary[2]);
        model.Variability.SdnnMs.Should().BeApproximately(0, 1e-6);
        model.Variability.RmssdMs.Should().BeApproximately(0, 1e-6);
        model.Variability.Pnn50.Should().Be(0);
    }

    [Fact]
    public void Alternating_brady_and_tachy_switches_states()
    {
        var peaks = new List<long> { 0 };
        var rr = new[] { 500d, 1200d, 500d, 1200d, 500d, 1200d };
        foreach (var interval in rr)
        {
            peaks.Add(peaks[^1] + (long)interval);
        }

        var model = CardiacMath.Evaluate(peaks, []);
        model.Rhythm.Transitions[2][0].Should().BeGreaterThan(model.Rhythm.Transitions[2][2]);
        model.Rhythm.Transitions[0][2].Should().BeGreaterThan(model.Rhythm.Transitions[0][0]);
        model.Variability.Pnn50.Should().Be(1);
    }

    [Theory]
    [InlineData(400, 1000, 400)]
    [InlineData(360, 800, 387.8)]
    public void Fridericia_matches_known_values(double qt, double rr, double expected)
    {
        CardiacMath.QtcFridericia(qt, rr).Should().BeApproximately(expected, 0.2);
    }

    [Fact]
    public void Framingham_and_hodges_match_known_values()
    {
        CardiacMath.QtcFramingham(400, 1000).Should().BeApproximately(400, 0.001);
        CardiacMath.QtcFramingham(400, 800).Should().BeApproximately(400 + 0.154 * 200, 0.001);
        CardiacMath.QtcHodges(400, 1000).Should().BeApproximately(400, 0.001);
        CardiacMath.QtcHodges(400, 600).Should().BeApproximately(400 + 1.75 * 40, 0.001);
    }

    [Fact]
    public void Corrected_qt_is_averaged_from_cycles()
    {
        var peaks = Peaks(1000, 4);
        var fiducials = new List<FiducialPoints>
        {
            new(0, 0, 80, null, null, 400, null, 0, 1)
        };
        var model = CardiacMath.Evaluate(peaks, fiducials);
        model.Variability.QtcFridericia.Should().BeApproximately(400, 0.001);
        model.Variability.QtcFramingham.Should().BeApproximately(400, 0.001);
        model.Variability.QtcHodges.Should().BeApproximately(400, 0.001);
    }

    [Fact]
    public void Analyzer_attaches_model_without_the_network()
    {
        var result = EcgAnalyzer.Analyze([], [], "male", useNeuralNetwork: false);
        result.Summary.Model.Should().NotBeNull();
        result.Summary.Predictions.Should().BeNull();
        result.Summary.Model!.Rhythm.States.Should().Equal("Brady", "Normal", "Tachy");
    }

    private static List<long> Peaks(long rr, int count)
    {
        var peaks = new List<long>(count);
        for (var i = 0; i < count; i++)
        {
            peaks.Add(i * rr);
        }

        return peaks;
    }
}
