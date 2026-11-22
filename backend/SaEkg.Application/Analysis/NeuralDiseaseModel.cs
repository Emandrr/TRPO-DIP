using System.Reflection;
using System.Text.Json;

namespace SaEkg.Application.Analysis;

public static class NeuralDiseaseModel
{
    private static readonly Net Model = Net.Load();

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

        return Model.Score([(hr - 80.0) / 40.0, (qtc - 430.0) / 50.0, pause, st / 0.15]);
    }

    private sealed class Net
    {
        private readonly ModelFile _file;

        private Net(ModelFile file) => _file = file;

        public static Net Load()
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(
                "SaEkg.Application.Analysis.disease-model.json")
                ?? throw new InvalidOperationException("disease-model.json is not embedded.");

            var file = JsonSerializer.Deserialize<ModelFile>(stream, new JsonSerializerOptions
            {
                PropertyNameCaseInsensitive = true
            }) ?? throw new InvalidOperationException("disease-model.json is empty.");

            var hidden = file.HiddenWeights.Length;
            var outputs = file.OutputWeights.Length;
            var inputs = hidden == 0 ? 0 : file.HiddenWeights[0].Length;
            var ok = hidden > 0
                && hidden == file.HiddenBias.Length
                && outputs > 0
                && outputs == file.OutputBias.Length
                && outputs == file.Labels.Length
                && file.HiddenWeights.All(row => row.Length == inputs)
                && file.OutputWeights.All(row => row.Length == hidden);
            if (!ok)
            {
                throw new InvalidOperationException("disease-model.json has a bad shape.");
            }

            return new Net(file);
        }

        public DiseaseScore[] Score(double[] input)
        {
            var hidden = new double[_file.HiddenBias.Length];
            for (var h = 0; h < hidden.Length; h++)
            {
                hidden[h] = Sigmoid(Dot(_file.HiddenWeights[h], input) + _file.HiddenBias[h]);
            }

            var scores = new DiseaseScore[_file.OutputBias.Length];
            for (var o = 0; o < scores.Length; o++)
            {
                var label = _file.Labels[o];
                var probability = Sigmoid(Dot(_file.OutputWeights[o], hidden) + _file.OutputBias[o]);
                scores[o] = new DiseaseScore(label.Code, label.Title, Math.Round(probability, 4));
            }

            return scores;
        }

        private static double Dot(IReadOnlyList<double> row, IReadOnlyList<double> input)
        {
            var sum = 0.0;
            for (var i = 0; i < input.Count; i++)
            {
                sum += row[i] * input[i];
            }

            return sum;
        }

        private static double Sigmoid(double x)
        {
            var e = Math.Exp(x < 0 ? x : -x);
            return x >= 0 ? 1.0 / (1.0 + e) : e / (1.0 + e);
        }
    }

    private sealed class ModelFile
    {
        public double[][] HiddenWeights { get; set; } = [];
        public double[] HiddenBias { get; set; } = [];
        public double[][] OutputWeights { get; set; } = [];
        public double[] OutputBias { get; set; } = [];
        public LabelFile[] Labels { get; set; } = [];
    }

    private sealed class LabelFile
    {
        public string Code { get; set; } = "";
        public string Title { get; set; } = "";
    }
}
