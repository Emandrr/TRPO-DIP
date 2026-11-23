namespace SaEkg.Application.Ecg;

public static class ImportantFindings
{
    private const int Limit = 30;
    private const int PerCode = 8;
    private const long MaxSpanMs = 3L * 3_600_000;

    private static readonly Dictionary<string, int> Weight = new(StringComparer.Ordinal)
    {
        ["PAUSE"] = 100,
        ["HR"] = 90,
        ["ST"] = 80,
        ["QTC"] = 70,
        ["RR_DEV"] = 55,
        ["RR"] = 50,
        ["QRS_DUR"] = 40,
        ["QRS_SHAPE"] = 35,
        ["PR"] = 25,
        ["QT"] = 20,
        ["P_WAVE"] = 15
    };

    public static IReadOnlyList<EcgAnomalyDto> Pick(IEnumerable<EcgAnomalyDto> items)
    {
        var ranked = items
            .Where(item => item.EndMs - item.StartMs <= MaxSpanMs)
            .OrderByDescending(Score)
            .ThenBy(item => item.StartMs)
            .ToList();
        var picked = new List<EcgAnomalyDto>();
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var item in ranked)
        {
            counts.TryGetValue(item.Code, out var count);
            if (count >= PerCode)
            {
                continue;
            }

            picked.Add(item);
            counts[item.Code] = count + 1;
            if (picked.Count >= Limit)
            {
                break;
            }
        }

        if (picked.Count < Limit)
        {
            var chosen = picked.ToHashSet();
            foreach (var item in ranked)
            {
                if (chosen.Contains(item))
                {
                    continue;
                }

                picked.Add(item);
                if (picked.Count >= Limit)
                {
                    break;
                }
            }
        }

        return picked.OrderBy(item => item.StartMs).ToList();
    }

    public static IReadOnlyList<EcgAnomalyDto> Selected(IEnumerable<EcgAnomalyDto> items, IEnumerable<Guid> ids)
    {
        var wanted = ids as IReadOnlySet<Guid> ?? ids.ToHashSet();
        return items.Where(item => wanted.Contains(item.Id)).OrderBy(item => item.StartMs).ToList();
    }

    private static double Score(EcgAnomalyDto item)
    {
        var span = Math.Max(0, item.EndMs - item.StartMs);
        var minutes = span / 60_000.0;
        var spanBoost = Math.Min(minutes, 20) * 2;
        Weight.TryGetValue(item.Code, out var weight);
        if (weight == 0 && !Weight.ContainsKey(item.Code))
        {
            weight = 10;
        }

        return weight + spanBoost + Deviation(item);
    }

    private static double Deviation(EcgAnomalyDto item)
    {
        var value = item.ValueMax ?? item.ValueMin;
        if (value is null)
        {
            return 0;
        }

        return item.Code switch
        {
            "HR" => Math.Min(40, Math.Abs(value.Value - 80) / 2),
            "ST" => Math.Min(40, Math.Abs(value.Value) * 100),
            "PAUSE" => Math.Min(40, value.Value * 10),
            _ => 0
        };
    }
}
