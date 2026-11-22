namespace SaEkg.Application.Analysis;

public static class NeuralDiseaseModel
{
    public static IReadOnlyList<DiseaseScore> Predict(
        AnalysisSummary summary,
        IReadOnlyList<DetectedAnomaly> anomalies)
    {
        var hr = summary.HrMean ?? 75;
        var qtc = summary.QtcMean ?? 420;
        var pause = anomalies.Any(a => a.IndicatorCode == "PAUSE") ? 1.0 : 0.0;
        var st = anomalies
            .Where(a => a.IndicatorCode == "ST")
            .Select(a => Math.Max(Math.Abs(a.ValueMin ?? 0), Math.Abs(a.ValueMax ?? 0)))
            .DefaultIfEmpty(0)
            .Max();

        var input = new[]
        {
            (hr - 80.0) / 40.0,
            (qtc - 430.0) / 50.0,
            pause,
            st / 0.15
        };

        var hidden = new[]
        {
            Sigmoid(Dot(input, [3.0, 0.0, 0.0, 0.0]) - 0.5),
            Sigmoid(Dot(input, [-3.0, 0.0, 0.2, 0.0]) - 0.5),
            Sigmoid(Dot(input, [0.0, 3.0, 0.0, 0.0]) - 0.4),
            Sigmoid(Dot(input, [0.0, 0.0, 2.0, 2.5]) - 1.2)
        };

        var scores = new (string Code, string Title, double Logit)[]
        {
            ("SINUS_TACH", "Синусовая тахикардия", Dot(hidden, [4.0, -1.0, 0.0, 0.0]) - 2.0),
            ("SINUS_BRADY", "Синусовая брадикардия", Dot(hidden, [-1.0, 4.0, 0.0, 0.5]) - 2.0),
            ("LONG_QTC", "Удлинённый QTc", Dot(hidden, [0.0, 0.0, 4.0, 0.0]) - 2.0),
            ("ST_DEVIATION", "Отклонение ST", Dot(hidden, [0.0, 0.0, 0.0, 4.0]) - 2.0)
        };

        return scores
            .Select(s => new DiseaseScore(s.Code, s.Title, Math.Round(Sigmoid(s.Logit), 4)))
            .ToArray();
    }

    private static double Dot(IReadOnlyList<double> left, IReadOnlyList<double> right)
    {
        var sum = 0.0;
        for (var i = 0; i < left.Count; i++)
        {
            sum += left[i] * right[i];
        }

        return sum;
    }

    private static double Sigmoid(double x)
    {
        if (x >= 0)
        {
            var z = Math.Exp(-x);
            return 1.0 / (1.0 + z);
        }

        var e = Math.Exp(x);
        return e / (1.0 + e);
    }
}
