using System.Reflection;
using System.Text.Json;

namespace SaEkg.Application.Analysis;

public static class NeuralDiseaseModel
{
    private static readonly TrainedNetwork Network = TrainedNetwork.Load();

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

        return Network.Predict(
        [
            (hr - 80.0) / 40.0,
            (qtc - 430.0) / 50.0,
            pause,
            st / 0.15
        ]);
    }

    private sealed class TrainedNetwork
    {
        private readonly double[][] _hiddenWeights;
        private readonly double[] _hiddenBias;
        private readonly double[][] _outputWeights;
        private readonly double[] _outputBias;
        private readonly (string Code, string Title)[] _labels;

        private TrainedNetwork(
            double[][] hiddenWeights,
            double[] hiddenBias,
            double[][] outputWeights,
            double[] outputBias,
            (string Code, string Title)[] labels)
        {
            _hiddenWeights = hiddenWeights;
            _hiddenBias = hiddenBias;
            _outputWeights = outputWeights;
            _outputBias = outputBias;
            _labels = labels;
        }

        public static TrainedNetwork Load()
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(
                "SaEkg.Application.Analysis.disease-model.json")
                ?? throw new InvalidOperationException("Файл обученной модели disease-model.json не найден.");

            var file = JsonSerializer.Deserialize<ModelFile>(stream, new JsonSerializerOptions
            {
                PropertyNameCaseInsensitive = true
            }) ?? throw new InvalidOperationException("Файл обученной модели пуст.");

            if (file.HiddenWeights.Length == 0
                || file.HiddenWeights.Length != file.HiddenBias.Length
                || file.OutputWeights.Length == 0
                || file.OutputWeights.Length != file.OutputBias.Length
                || file.OutputWeights.Length != file.Labels.Length)
            {
                throw new InvalidOperationException("Файл обученной модели имеет несогласованные размеры.");
            }

            var inputSize = file.HiddenWeights[0].Length;
            if (file.HiddenWeights.Any(row => row.Length != inputSize)
                || file.OutputWeights.Any(row => row.Length != file.HiddenWeights.Length))
            {
                throw new InvalidOperationException("Файл обученной модели имеет несогласованные размеры.");
            }

            return new TrainedNetwork(
                file.HiddenWeights,
                file.HiddenBias,
                file.OutputWeights,
                file.OutputBias,
                file.Labels.Select(x => (x.Code, x.Title)).ToArray());
        }

        public DiseaseScore[] Predict(double[] input)
        {
            var hidden = new double[_hiddenBias.Length];
            for (var h = 0; h < hidden.Length; h++)
            {
                var sum = _hiddenBias[h];
                var row = _hiddenWeights[h];
                for (var i = 0; i < input.Length; i++)
                {
                    sum += row[i] * input[i];
                }

                hidden[h] = Sigmoid(sum);
            }

            var scores = new DiseaseScore[_outputBias.Length];
            for (var o = 0; o < scores.Length; o++)
            {
                var sum = _outputBias[o];
                var row = _outputWeights[o];
                for (var h = 0; h < hidden.Length; h++)
                {
                    sum += row[h] * hidden[h];
                }

                var label = _labels[o];
                scores[o] = new DiseaseScore(label.Code, label.Title, Math.Round(Sigmoid(sum), 4));
            }

            return scores;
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
