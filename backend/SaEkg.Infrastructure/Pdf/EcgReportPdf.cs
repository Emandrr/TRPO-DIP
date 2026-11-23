using System.Globalization;
using PdfSharp.Drawing;
using PdfSharp.Pdf;
using SaEkg.Application.Ecg;

namespace SaEkg.Infrastructure.Pdf;

public static class EcgReportPdf
{
    public static byte[] Render(EcgReportPdfDocument document)
    {
        SaEkgFontResolver.Ensure();
        using var pdf = new PdfDocument();
        pdf.Info.Title = "ЭКГ: выявленные состояния";
        var page = pdf.AddPage();
        page.Width = XUnit.FromMillimeter(210);
        page.Height = XUnit.FromMillimeter(297);
        var gfx = XGraphics.FromPdfPage(page);
        var title = new XFont("SaEkg", 16, XFontStyleEx.Bold);
        var body = new XFont("SaEkg", 11, XFontStyleEx.Regular);
        var head = new XFont("SaEkg", 12, XFontStyleEx.Bold);
        var left = 40.0;
        var width = page.Width.Point - 80;
        var y = 36.0;

        gfx.DrawString("ЭКГ: выявленные состояния", title, XBrushes.Black, new XRect(left, y, width, 22), XStringFormats.TopLeft);
        y += 26;
        var period = $"{document.StartedAt:dd.MM.yyyy HH:mm} – {document.EndedAt:dd.MM.yyyy HH:mm}";
        gfx.DrawString(period, body, XBrushes.Black, new XRect(left, y, width, 16), XStringFormats.TopLeft);
        y += 16;
        var mean = document.HrMean is null ? "—" : Math.Round(document.HrMean.Value).ToString(CultureInfo.InvariantCulture);
        gfx.DrawString($"Принято отведение {document.Lead}. ЧСС средняя {mean} уд/мин.", body, XBrushes.Black, new XRect(left, y, width, 16), XStringFormats.TopLeft);
        y += 22;

        foreach (var finding in document.Findings)
        {
            if (y > page.Height.Point - 150)
            {
                gfx.Dispose();
                page = pdf.AddPage();
                page.Width = XUnit.FromMillimeter(210);
                page.Height = XUnit.FromMillimeter(297);
                gfx = XGraphics.FromPdfPage(page);
                y = 36;
            }

            gfx.DrawString($"{finding.Number}. {finding.Title}", head, XBrushes.Black, new XRect(left, y, width, 16), XStringFormats.TopLeft);
            y += 18;
            gfx.DrawString(
                $"Интервал: {Stamp(finding.StartMs)} – {Stamp(finding.EndMs)}    ЧСС ср. ≈ {finding.HeartRate} уд/мин",
                body,
                XBrushes.Black,
                new XRect(left, y, width, 16),
                XStringFormats.TopLeft);
            y += 16;
            var value = string.IsNullOrWhiteSpace(finding.ValueText) ? "—" : finding.ValueText;
            var reference = string.IsNullOrWhiteSpace(finding.Reference) ? "—" : finding.Reference;
            gfx.DrawString($"Значение: {value}. Эталон: {reference}.", body, XBrushes.Black, new XRect(left, y, width, 16), XStringFormats.TopLeft);
            y += 18;
            DrawTimeline(gfx, left, y, width, document.DurationSec, finding.StartMs, finding.EndMs);
            y += 16;
            DrawStrip(gfx, left, y, width, 52, finding.Strip);
            y += 64;
        }

        gfx.Dispose();
        using var stream = new MemoryStream();
        pdf.Save(stream, false);
        return stream.ToArray();
    }

    public static string Stamp(long ms)
    {
        if (ms < 0)
        {
            ms = 0;
        }

        var total = ms / 1000;
        return $"{total / 3600:00}:{(total / 60) % 60:00}:{total % 60:00}";
    }

    public static string HeartRate(EcgAnomalyDto item, double? mean)
    {
        double? value = item.Code == "HR" ? item.ValueMax ?? item.ValueMin : mean;
        return value is null ? "—" : Math.Round(value.Value).ToString(CultureInfo.InvariantCulture);
    }

    public static string ValueText(EcgAnomalyDto item)
    {
        var min = item.ValueMin ?? item.ValueMax;
        var max = item.ValueMax ?? item.ValueMin;
        if (min is null || max is null)
        {
            return "";
        }

        var body = Math.Abs(min.Value - max.Value) < 0.05
            ? Format(min.Value)
            : $"{Format(min.Value)}–{Format(max.Value)}";
        return string.IsNullOrWhiteSpace(item.Unit) ? body : $"{body} {item.Unit}";
    }

    private static string Format(double value)
    {
        var text = Math.Abs(value) >= 100
            ? Math.Round(value).ToString(CultureInfo.InvariantCulture)
            : value.ToString("0.##", CultureInfo.InvariantCulture);
        return text.Replace('.', ',');
    }

    private static void DrawTimeline(XGraphics gfx, double x, double y, double width, double durationSec, long startMs, long endMs)
    {
        gfx.DrawRectangle(new XSolidBrush(XColor.FromArgb(230, 235, 242)), x, y, width, 8);
        var durationMs = Math.Max(1, durationSec * 1000);
        var markX = x + width * (startMs / durationMs);
        var markWidth = Math.Max(2, width * ((endMs - startMs) / durationMs));
        if (markX + markWidth > x + width)
        {
            markWidth = x + width - markX;
        }

        gfx.DrawRectangle(new XSolidBrush(XColor.FromArgb(183, 28, 28)), markX, y, Math.Max(1, markWidth), 8);
    }

    private static void DrawStrip(XGraphics gfx, double x, double y, double width, double height, IReadOnlyList<DownsampledPoint> points)
    {
        gfx.DrawRectangle(new XPen(XColor.FromArgb(214, 69, 88), 0.6), x, y, width, height);
        if (points.Count < 2)
        {
            return;
        }

        var mids = points.Select(point => (point.MinUv + point.MaxUv) / 2).ToArray();
        var ordered = mids.OrderBy(value => value).ToArray();
        var baseline = ordered[ordered.Length / 2];
        var peak = mids.Max(value => Math.Abs(value - baseline));
        if (peak < 80)
        {
            peak = 80;
        }

        var pen = new XPen(XColor.FromArgb(27, 58, 107), 1);
        var path = new XPoint[mids.Length];
        for (var i = 0; i < mids.Length; i++)
        {
            var px = x + 2 + (width - 4) * i / (mids.Length - 1);
            var py = y + height / 2 - (mids[i] - baseline) / peak * (height / 2 - 4);
            path[i] = new XPoint(px, py);
        }

        gfx.DrawLines(pen, path);
    }
}
