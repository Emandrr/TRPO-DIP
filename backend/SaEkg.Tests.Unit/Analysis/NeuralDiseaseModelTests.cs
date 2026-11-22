using FluentAssertions;
using SaEkg.Application.Analysis;
using Xunit;

namespace SaEkg.Tests.Unit.Analysis;

public class NeuralDiseaseModelTests
{
    [Fact]
    public void High_heart_rate_raises_tachycardia_score()
    {
        var calm = Predict(75, 420);
        var fast = Predict(140, 420);
        Score(fast, "SINUS_TACH").Should().BeGreaterThan(Score(calm, "SINUS_TACH"));
        Score(fast, "SINUS_TACH").Should().BeGreaterThan(0.5);
    }

    [Fact]
    public void Low_heart_rate_raises_bradycardia_score()
    {
        var slow = Predict(42, 420);
        Score(slow, "SINUS_BRADY").Should().BeGreaterThan(0.5);
        Score(slow, "SINUS_TACH").Should().BeLessThan(Score(slow, "SINUS_BRADY"));
    }

    [Fact]
    public void Long_qtc_raises_its_own_score()
    {
        var normal = Predict(75, 400);
        var longQt = Predict(75, 520);
        Score(longQt, "LONG_QTC").Should().BeGreaterThan(Score(normal, "LONG_QTC"));
        Score(longQt, "LONG_QTC").Should().BeGreaterThan(0.5);
    }

    [Fact]
    public void St_shift_raises_deviation_score()
    {
        var summary = new AnalysisSummary(75, 75, 75, 800, 420, 1, 10, 0);
        var calm = NeuralDiseaseModel.Predict(summary, []);
        var shifted = NeuralDiseaseModel.Predict(summary,
        [
            new DetectedAnomaly("ST", "High", "Смещение ST", 0, 60, 0.2, 0.2, "мВ", "0.1", 1)
        ]);
        Score(shifted, "ST_DEVIATION").Should().BeGreaterThan(Score(calm, "ST_DEVIATION"));
        Score(shifted, "ST_DEVIATION").Should().BeGreaterThan(0.5);
    }

    [Fact]
    public void Disabled_network_leaves_predictions_empty()
    {
        var result = EcgAnalyzer.Analyze([], [], "male", useNeuralNetwork: false);
        result.Summary.Predictions.Should().BeNull();
    }

    private static IReadOnlyList<DiseaseScore> Predict(double hr, double qtc)
    {
        var summary = new AnalysisSummary(hr, hr, hr, 60000.0 / hr, qtc, 1, 10, 0);
        return NeuralDiseaseModel.Predict(summary, []);
    }

    private static double Score(IReadOnlyList<DiseaseScore> scores, string code) =>
        scores.Single(s => s.Code == code).Probability;
}
