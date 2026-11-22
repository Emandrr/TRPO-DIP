namespace SaEkg.Application.Analysis;

public static class CardiacMath
{
    private static readonly string[] States = ["Brady", "Normal", "Tachy"];

    public static MathematicalModel Evaluate(
        IReadOnlyList<long> rPeaksMs,
        IReadOnlyList<FiducialPoints> fiducials)
    {
        var rr = SuccessiveRr(rPeaksMs);
        return new MathematicalModel(BuildMarkov(rr), BuildVariability(rr, rPeaksMs, fiducials));
    }

    public static double QtcFridericia(double qtMs, double rrMs) => qtMs / Math.Cbrt(rrMs / 1000.0);

    public static double QtcFramingham(double qtMs, double rrMs) => qtMs + 0.154 * (1000.0 - rrMs);

    public static double QtcHodges(double qtMs, double rrMs) => qtMs + 1.75 * (60000.0 / rrMs - 60.0);

    private static RhythmMarkov BuildMarkov(IReadOnlyList<double> rr)
    {
        // Prior of one count keeps every row stochastic when a rhythm state was not observed.
        var counts = new double[3, 3];
        for (var i = 0; i < 3; i++)
        {
            for (var j = 0; j < 3; j++)
            {
                counts[i, j] = 1;
            }
        }

        for (var i = 0; i < rr.Count - 1; i++)
        {
            counts[StateOf(rr[i]), StateOf(rr[i + 1])] += 1;
        }

        var transitions = new double[3][];
        for (var row = 0; row < 3; row++)
        {
            var sum = counts[row, 0] + counts[row, 1] + counts[row, 2];
            transitions[row] = new[]
            {
                counts[row, 0] / sum,
                counts[row, 1] / sum,
                counts[row, 2] / sum
            };
        }

        var pi = new[] { 1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0 };
        for (var step = 0; step < 64; step++)
        {
            var next = new[]
            {
                pi[0] * transitions[0][0] + pi[1] * transitions[1][0] + pi[2] * transitions[2][0],
                pi[0] * transitions[0][1] + pi[1] * transitions[1][1] + pi[2] * transitions[2][1],
                pi[0] * transitions[0][2] + pi[1] * transitions[1][2] + pi[2] * transitions[2][2]
            };
            pi = next;
        }

        return new RhythmMarkov(
            States,
            transitions.Select(row => (IReadOnlyList<double>)row).ToArray(),
            pi,
            Math.Max(0, rr.Count - 1));
    }

    private static VariabilityMetrics BuildVariability(
        IReadOnlyList<double> rr,
        IReadOnlyList<long> rPeaksMs,
        IReadOnlyList<FiducialPoints> fiducials)
    {
        double? sdnn = null;
        double? rmssd = null;
        double? pnn50 = null;
        double? sd1 = null;
        double? sd2 = null;
        if (rr.Count >= 2)
        {
            var mean = rr.Average();
            var variance = rr.Sum(x => (x - mean) * (x - mean)) / (rr.Count - 1);
            sdnn = Math.Sqrt(variance);

            double sq = 0;
            var over50 = 0;
            for (var i = 0; i < rr.Count - 1; i++)
            {
                var diff = rr[i + 1] - rr[i];
                sq += diff * diff;
                if (Math.Abs(diff) > 50)
                {
                    over50++;
                }
            }

            rmssd = Math.Sqrt(sq / (rr.Count - 1));
            pnn50 = (double)over50 / (rr.Count - 1);
            sd1 = rmssd / Math.Sqrt(2);
            var sd2Sq = 2 * sdnn.Value * sdnn.Value - sd1.Value * sd1.Value;
            sd2 = Math.Sqrt(Math.Max(0, sd2Sq));
        }

        var fridericia = new List<double>();
        var framingham = new List<double>();
        var hodges = new List<double>();
        foreach (var f in fiducials)
        {
            if (f.QOnMs is null || f.TOffMs is null)
            {
                continue;
            }

            var cycleRr = FindRr(rPeaksMs, f.RMs);
            if (cycleRr is null or <= 0)
            {
                continue;
            }

            var qt = f.TOffMs.Value - f.QOnMs.Value;
            fridericia.Add(QtcFridericia(qt, cycleRr.Value));
            framingham.Add(QtcFramingham(qt, cycleRr.Value));
            hodges.Add(QtcHodges(qt, cycleRr.Value));
        }

        return new VariabilityMetrics(
            sdnn,
            rmssd,
            pnn50,
            sd1,
            sd2,
            fridericia.Count > 0 ? fridericia.Average() : null,
            framingham.Count > 0 ? framingham.Average() : null,
            hodges.Count > 0 ? hodges.Average() : null);
    }

    private static int StateOf(double rrMs)
    {
        if (rrMs < ReferenceRanges.RrMinMs)
        {
            return 2;
        }

        if (rrMs > ReferenceRanges.RrMaxMs)
        {
            return 0;
        }

        return 1;
    }

    private static List<double> SuccessiveRr(IReadOnlyList<long> rPeaksMs)
    {
        var rr = new List<double>(Math.Max(0, rPeaksMs.Count - 1));
        for (var i = 0; i < rPeaksMs.Count - 1; i++)
        {
            rr.Add(rPeaksMs[i + 1] - rPeaksMs[i]);
        }

        return rr;
    }

    private static double? FindRr(IReadOnlyList<long> rPeaksMs, long rMs)
    {
        for (var i = 0; i < rPeaksMs.Count - 1; i++)
        {
            if (rPeaksMs[i] == rMs)
            {
                return rPeaksMs[i + 1] - rPeaksMs[i];
            }
        }

        return null;
    }
}
