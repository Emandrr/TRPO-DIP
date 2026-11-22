import {
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  ViewChild,
  inject,
  signal,
} from '@angular/core';
import uPlot from 'uplot';
import { DownsampledPoint, EcgAnomaly, EcgGap, EcgMark } from '../../core/api/api.models';
import { EcgApiService } from '../../core/api/ecg-api.service';
import { RU } from '../../core/i18n/ru';

interface DraftMark {
  startMs: number;
  endMs: number;
}

@Component({
  selector: 'app-ecg-chart',
  templateUrl: './ecg-chart.component.html',
  styleUrl: './ecg-chart.component.scss',
})
export class EcgChartComponent implements OnChanges, OnInit, OnDestroy {
  @Input({ required: true }) recordId!: string;
  @Input() durationMs = 0;
  @Input() heartRate: number | null = null;
  @Input() anomalies: EcgAnomaly[] = [];
  @Input() gaps: EcgGap[] = [];

  @ViewChild('overviewEl', { static: true }) overviewEl!: ElementRef<HTMLDivElement>;
  @ViewChild('detailEl', { static: true }) detailEl!: ElementRef<HTMLDivElement>;

  readonly t = RU;
  readonly speeds = [25, 50, 100];
  readonly gains = [5, 10, 20, 40];
  readonly speed = signal(50);
  readonly gain = signal(10);

  private readonly api = inject(EcgApiService);
  private readonly pxPerMm = 12;
  private readonly overviewHeight = 72;
  private detailHeight = 520;
  private halfMv = 2;
  private readonly trace = '#1b3a6b';
  private overview: uPlot | null = null;
  private detail: uPlot | null = null;
  private samples: DownsampledPoint[] = [];
  private detailPoints: DownsampledPoint[] = [];
  private baselineUv = 0;
  private resizeObserver: ResizeObserver | null = null;
  private pan: { x: number; start: number } | null = null;
  private windowStartMs = 0;
  private windowMs = 2_000;
  private detailToken = 0;
  private lastWidth = 0;

  readonly rangeLabel = signal('');
  readonly loading = signal(false);
  readonly marking = signal(false);
  readonly draft = signal<DraftMark | null>(null);
  readonly label = signal('');
  readonly note = signal('');
  readonly saving = signal(false);
  readonly saved = signal<EcgMark[]>([]);

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['recordId'] || changes['durationMs']) {
      this.bootstrap();
    } else if (changes['anomalies'] || changes['gaps']) {
      this.detail?.redraw();
    }
  }

  ngOnInit(): void {
    const detail = this.detailEl.nativeElement;
    detail.addEventListener('wheel', this.onWheel, { passive: false });
    detail.addEventListener('pointerdown', this.onPointerDown);
    detail.addEventListener('pointermove', this.onPointerMove);
    detail.addEventListener('pointerup', this.onPointerUp);
    detail.addEventListener('pointercancel', this.onPointerUp);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.overviewEl.nativeElement);
  }

  ngOnDestroy(): void {
    const detail = this.detailEl.nativeElement;
    detail.removeEventListener('wheel', this.onWheel);
    detail.removeEventListener('pointerdown', this.onPointerDown);
    detail.removeEventListener('pointermove', this.onPointerMove);
    detail.removeEventListener('pointerup', this.onPointerUp);
    detail.removeEventListener('pointercancel', this.onPointerUp);
    this.resizeObserver?.disconnect();
    this.overview?.destroy();
    this.detail?.destroy();
  }

  nudge(direction: number): void {
    this.placeWindow(this.windowStartMs + direction * this.windowMs * 0.5);
  }

  setSpeed(mmPerSec: number): void {
    const center = this.windowStartMs + this.windowMs / 2;
    this.speed.set(mmPerSec);
    this.syncPaper(center);
  }

  setGain(mmPerMv: number): void {
    this.gain.set(mmPerMv);
    this.fitPaper();
    if (!this.detail) {
      return;
    }
    this.detail.setSize({ width: this.plotWidth(this.detailEl.nativeElement), height: this.detailHeight });
    this.detail.setScale('y', { min: -this.halfMv, max: this.halfMv });
  }

  toggleMark(): void {
    this.marking.update((on) => !on);
    this.paintDetail();
  }

  jump(startMs: number, endMs: number): void {
    this.placeWindow((startMs + endMs) / 2 - this.windowMs / 2);
  }

  jumpToAnomaly(item: EcgAnomaly): void {
    this.jump(item.startMs, item.endMs);
  }

  saveMark(): void {
    const draft = this.draft();
    const name = this.label().trim();
    if (!draft || !name || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api
      .createMark(this.recordId, {
        startMs: draft.startMs,
        endMs: draft.endMs,
        label: name,
        note: this.note().trim() || null,
      })
      .subscribe({
        next: (mark) => {
          this.saved.update((items) => [...items, mark].sort((a, b) => a.startMs - b.startMs));
          this.draft.set(null);
          this.label.set('');
          this.note.set('');
          this.marking.set(false);
          this.saving.set(false);
          this.paintDetail();
        },
        error: () => this.saving.set(false),
      });
  }

  remove(mark: EcgMark): void {
    this.api.deleteMark(this.recordId, mark.id).subscribe({
      next: () => {
        this.saved.update((items) => items.filter((item) => item.id !== mark.id));
        this.detail?.redraw();
      },
    });
  }

  cancelDraft(): void {
    this.draft.set(null);
    this.detail?.redraw();
  }

  text(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  fmtMs(ms: number): string {
    return this.paperTime(ms / 1000);
  }

  hrText(): string {
    return this.heartRate == null ? '' : String(Math.round(this.heartRate));
  }

  private bootstrap(): void {
    if (!this.recordId || this.durationMs <= 0) {
      return;
    }
    this.overview?.destroy();
    this.overview = null;
    this.detail?.destroy();
    this.detail = null;
    this.speed.set(50);
    this.gain.set(10);
    this.windowStartMs = 0;
    this.samples = [];
    this.detailPoints = [];
    this.draft.set(null);
    this.syncPaper(0);
    this.api.listMarks(this.recordId).subscribe({
      next: (items) => this.saved.set(items),
      error: () => this.saved.set([]),
    });
    this.loadRecording();
  }

  private loadRecording(): void {
    const token = ++this.detailToken;
    this.loading.set(true);
    this.api.getSignal(this.recordId, 0, this.durationMs, 200_000).subscribe({
      next: (points) => {
        if (token !== this.detailToken) {
          return;
        }
        this.samples = points;
        this.baselineUv = this.baseline(points);
        this.fitPaper();
        this.paintOverview(this.sparkline(points));
        this.syncPaper(0);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  private paintOverview(points: DownsampledPoint[]): void {
    const data: uPlot.AlignedData = [
      points.map((point) => point.offsetMs / 1000),
      points.map((point) => (point.minUv + point.maxUv) / 2),
    ];
    if (this.overview) {
      this.overview.setData(data);
      this.overview.redraw();
      return;
    }
    this.overview = new uPlot(
      {
        width: this.plotWidth(this.overviewEl.nativeElement),
        height: this.overviewHeight,
        series: [{}, { stroke: this.trace, width: 1.5, points: { show: false } }],
        scales: {
          x: { time: false, min: 0, max: Math.max(this.durationMs / 1000, 0.001) },
          y: this.fittedRange(points),
        },
        axes: [{ show: false }, { show: false }],
        legend: { show: false },
        cursor: { drag: { x: true, y: false, setScale: false }, points: { show: false }, y: false },
        hooks: {
          draw: [((u: uPlot) => this.drawOverview(u))],
          setSelect: [
            (u) => {
              const left = u.select.left;
              const widthPx = u.select.width;
              u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
              const start = u.posToVal(left, 'x') * 1000;
              const end = widthPx < 4 ? start : u.posToVal(left + widthPx, 'x') * 1000;
              this.placeWindow((start + end) / 2 - this.windowMs / 2);
            },
          ],
        },
      },
      data,
      this.overviewEl.nativeElement,
    );
  }

  private paintDetail(): void {
    const points = this.detailPoints;
    const data = this.seriesData(points);
    const marking = this.marking();
    this.detail?.destroy();
    this.detail = new uPlot(
      {
        width: this.plotWidth(this.detailEl.nativeElement),
        height: this.detailHeight,
        series: [{}, { stroke: this.trace, width: 2.5, points: { show: false }, scale: 'y', auto: false }],
        scales: {
          x: {
            time: false,
            auto: false,
            range: () => [this.windowStartMs / 1000, (this.windowStartMs + this.windowMs) / 1000],
          },
          y: { auto: false, range: () => [-this.halfMv, this.halfMv] },
        },
        axes: [this.timeAxis(), this.voltageAxis()],
        legend: { show: false },
        cursor: {
          drag: { x: marking, y: false, setScale: false },
          points: { show: false },
          y: false,
        },
        hooks: {
          drawClear: [((u: uPlot) => this.drawGrid(u))],
          draw: [((u: uPlot) => this.drawDetailMarks(u))],
          setSelect: [
            (u) => {
              if (!this.marking()) {
                return;
              }
              const widthPx = u.select.width;
              const left = u.select.left;
              u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
              if (widthPx < 4) {
                return;
              }
              let start = u.posToVal(left, 'x') * 1000;
              let end = u.posToVal(left + widthPx, 'x') * 1000;
              if (end < start) {
                const swap = start;
                start = end;
                end = swap;
              }
              start = Math.max(0, start);
              end = Math.min(this.durationMs, end);
              if (end - start < 40) {
                return;
              }
              this.draft.set({ startMs: Math.round(start), endMs: Math.round(end) });
              u.redraw();
            },
          ],
        },
      },
      data,
      this.detailEl.nativeElement,
    );
  }

  private timeAxis(): uPlot.Axis {
    const step = 5 / this.speed();
    return {
      space: 64,
      stroke: '#9a4a52',
      splits: (_u, _axis, min, max) => this.ticks(min, max, step),
      values: (_u, splits) => splits.map((value) => this.paperTime(value)),
    };
  }

  private voltageAxis(): uPlot.Axis {
    const step = 5 / this.gain();
    return {
      size: 46,
      space: 28,
      stroke: '#9a4a52',
      splits: (_u, _axis, min, max) => this.ticks(min, max, step),
      values: (_u, splits) => splits.map((value) => this.paperMv(value)),
    };
  }

  private ticks(min: number, max: number, step: number): number[] {
    const out: number[] = [];
    const start = Math.ceil(min / step - 1e-6) * step;
    for (let value = start; value <= max + step * 0.01; value += step) {
      out.push(value);
    }
    return out;
  }

  private drawOverview(u: uPlot): void {
    this.shade(u, this.windowStartMs, this.windowStartMs + this.windowMs, 'rgba(27, 58, 107, 0.16)');
  }

  private drawDetailMarks(u: uPlot): void {
    this.strokeEnvelope(u, this.detailPoints, (uv) => this.mv(uv));
    for (const gap of this.gaps) {
      this.shade(u, gap.startMs, gap.endMs, 'rgba(120, 120, 120, 0.18)');
    }
    for (const item of this.anomalies) {
      this.shade(u, item.startMs, item.endMs, 'rgba(27, 58, 107, 0.06)');
      this.caption(u, item.startMs, item.title, '#1b3a6b');
    }
    for (const mark of this.saved()) {
      this.shade(u, mark.startMs, mark.endMs, 'rgba(183, 28, 28, 0.08)');
      this.caption(u, mark.startMs, mark.label, '#b71c1c');
    }
    const draft = this.draft();
    if (draft) {
      this.shade(u, draft.startMs, draft.endMs, 'rgba(183, 28, 28, 0.16)');
    }
  }

  private drawGrid(u: uPlot): void {
    const x0 = u.scales['x'].min ?? 0;
    const x1 = u.scales['x'].max ?? 1;
    const y0 = u.scales['y'].min ?? -1;
    const y1 = u.scales['y'].max ?? 1;
    const xMm = 1 / this.speed();
    const yMm = 1 / this.gain();
    const ctx = u.ctx;
    ctx.save();
    ctx.fillStyle = '#fff0f2';
    ctx.fillRect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height);
    ctx.lineWidth = 1;
    this.strokeGrid(ctx, u, x0, x1, xMm, y0, y1, yMm, '#f09aa6');
    ctx.lineWidth = 1.5;
    this.strokeGrid(ctx, u, x0, x1, xMm * 5, y0, y1, yMm * 5, '#d64558');
    ctx.restore();
  }

  private strokeGrid(
    ctx: CanvasRenderingContext2D,
    u: uPlot,
    x0: number,
    x1: number,
    xStep: number,
    y0: number,
    y1: number,
    yStep: number,
    color: string,
  ): void {
    ctx.beginPath();
    ctx.strokeStyle = color;
    for (const x of this.ticks(x0, x1, xStep)) {
      const px = Math.round(u.valToPos(x, 'x', true)) + 0.5;
      ctx.moveTo(px, u.bbox.top);
      ctx.lineTo(px, u.bbox.top + u.bbox.height);
    }
    for (const y of this.ticks(y0, y1, yStep)) {
      const py = Math.round(u.valToPos(y, 'y', true)) + 0.5;
      ctx.moveTo(u.bbox.left, py);
      ctx.lineTo(u.bbox.left + u.bbox.width, py);
    }
    ctx.stroke();
  }

  private caption(u: uPlot, startMs: number, text: string, color: string): void {
    const x = u.valToPos(startMs / 1000, 'x', true);
    if (x < u.bbox.left - 8 || x > u.bbox.left + u.bbox.width) {
      return;
    }
    const ctx = u.ctx;
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = '12px Segoe UI, sans-serif';
    ctx.fillText(text, Math.min(x + 4, u.bbox.left + u.bbox.width - 48), u.bbox.top + 16);
    ctx.restore();
  }

  private strokeEnvelope(u: uPlot, points: DownsampledPoint[], yOf: (uv: number) => number): void {
    if (points.length === 0) {
      return;
    }
    const ctx = u.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = this.trace;
    ctx.lineWidth = 1;
    const left = u.bbox.left;
    const right = left + u.bbox.width;
    for (const point of points) {
      const x = u.valToPos(point.offsetMs / 1000, 'x', true);
      if (x < left || x > right) {
        continue;
      }
      ctx.moveTo(x, u.valToPos(yOf(point.minUv), 'y', true));
      ctx.lineTo(x, u.valToPos(yOf(point.maxUv), 'y', true));
    }
    ctx.stroke();
    ctx.restore();
  }

  private shade(u: uPlot, startMs: number, endMs: number, color: string): void {
    const x0 = u.valToPos(startMs / 1000, 'x', true);
    const x1 = u.valToPos(endMs / 1000, 'x', true);
    const left = Math.max(u.bbox.left, Math.min(x0, x1));
    const right = Math.min(u.bbox.left + u.bbox.width, Math.max(x0, x1));
    if (right <= left) {
      return;
    }
    u.ctx.fillStyle = color;
    u.ctx.fillRect(left, u.bbox.top, right - left, u.bbox.height);
  }

  private seriesData(points: DownsampledPoint[]): uPlot.AlignedData {
    return [
      points.map((point) => point.offsetMs / 1000),
      points.map((point) => this.mv((point.minUv + point.maxUv) / 2)),
    ];
  }

  private fitPaper(): void {
    const pxPerMv = this.gain() * this.pxPerMm;
    const peak = this.peakMv();
    let half = Math.max(2, peak * 1.2);
    let height = Math.round(half * 2 * pxPerMv + 48);
    if (height > 1200) {
      height = 1200;
      half = (height - 48) / 2 / pxPerMv;
    }
    if (height < 360) {
      height = 360;
      half = (height - 48) / 2 / pxPerMv;
    }
    this.halfMv = half;
    this.detailHeight = height;
  }

  private peakMv(): number {
    let peak = 0;
    for (const point of this.samples) {
      peak = Math.max(peak, Math.abs(this.mv(point.minUv)), Math.abs(this.mv(point.maxUv)));
    }
    return peak;
  }

  private sparkline(points: DownsampledPoint[]): DownsampledPoint[] {
    const buckets = 1600;
    if (points.length <= buckets) {
      return points;
    }
    const size = Math.ceil(points.length / buckets);
    const out: DownsampledPoint[] = [];
    for (let i = 0; i < points.length; i += size) {
      const end = Math.min(points.length, i + size);
      let min = points[i].minUv;
      let max = points[i].maxUv;
      for (let j = i + 1; j < end; j++) {
        min = Math.min(min, points[j].minUv);
        max = Math.max(max, points[j].maxUv);
      }
      out.push({ offsetMs: points[i].offsetMs, minUv: min, maxUv: max });
    }
    return out;
  }

  private visibleSamples(): DownsampledPoint[] {
    const from = this.windowStartMs;
    const to = from + this.windowMs;
    return this.samples.filter((point) => point.offsetMs >= from && point.offsetMs <= to);
  }

  private mv(uv: number): number {
    return (uv - this.baselineUv) / 1000;
  }

  private fittedRange(points: DownsampledPoint[]): { min: number; max: number } {
    if (points.length === 0) {
      return { min: -500, max: 500 };
    }
    let min = points[0].minUv;
    let max = points[0].maxUv;
    for (const point of points) {
      min = Math.min(min, point.minUv);
      max = Math.max(max, point.maxUv);
    }
    if (min === max) {
      min -= 100;
      max += 100;
    }
    const pad = (max - min) * 0.12;
    return { min: min - pad, max: max + pad };
  }

  private baseline(points: DownsampledPoint[]): number {
    if (points.length === 0) {
      return 0;
    }
    const mids = points.map((point) => (point.minUv + point.maxUv) / 2).sort((a, b) => a - b);
    return mids[Math.floor(mids.length / 2)] ?? 0;
  }

  private syncPaper(centerMs: number): void {
    const plotPx = Math.max(240, this.plotWidth(this.detailEl.nativeElement) - 52);
    this.windowMs = this.clampWindow((plotPx / (this.speed() * this.pxPerMm)) * 1000);
    this.placeWindow(centerMs - this.windowMs / 2);
  }

  private placeWindow(startMs: number): void {
    const maxStart = Math.max(0, this.durationMs - this.windowMs);
    this.windowStartMs = Math.round(Math.min(Math.max(0, startMs), maxStart));
    this.detailPoints = this.visibleSamples();
    this.syncLabel();
    this.overview?.redraw();
    if (this.samples.length === 0) {
      return;
    }
    if (!this.detail) {
      this.paintDetail();
      return;
    }
    this.detail.setData(this.seriesData(this.detailPoints));
    this.detail.setScale('x', { min: this.windowStartMs / 1000, max: (this.windowStartMs + this.windowMs) / 1000 });
  }

  private clampWindow(ms: number): number {
    const min = Math.min(200, Math.max(this.durationMs, 1));
    const max = Math.max(min, this.durationMs);
    return Math.round(Math.min(max, Math.max(min, ms)));
  }

  private syncLabel(): void {
    const end = Math.min(this.durationMs, this.windowStartMs + this.windowMs);
    this.rangeLabel.set(`${this.paperTime(this.windowStartMs / 1000)} – ${this.paperTime(end / 1000)}`);
  }

  private paperTime(sec: number): string {
    const digits = this.speed() >= 100 ? 2 : 1;
    const text = Math.max(0, sec).toFixed(digits).replace('.', ',');
    return `${text} с`;
  }

  private paperMv(value: number): string {
    const rounded = Math.round(value * 10) / 10;
    if (Math.abs(rounded) < 0.05) {
      return '0';
    }
    return rounded.toFixed(1).replace('.', ',');
  }

  private plotWidth(el: HTMLElement): number {
    return Math.max(320, el.clientWidth || el.parentElement?.clientWidth || 800);
  }

  private resize(): void {
    if (this.durationMs <= 0) {
      return;
    }
    const width = this.plotWidth(this.overviewEl.nativeElement);
    if (Math.abs(width - this.lastWidth) < 6) {
      return;
    }
    this.lastWidth = width;
    this.overview?.setSize({ width, height: this.overviewHeight });
    this.detail?.setSize({ width, height: this.detailHeight });
    this.syncPaper(this.windowStartMs + this.windowMs / 2);
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const direction = event.deltaY > 0 ? 1 : -1;
    this.placeWindow(this.windowStartMs + direction * this.windowMs * 0.2);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.marking() || event.button !== 0) {
      return;
    }
    this.pan = { x: event.clientX, start: this.windowStartMs };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.pan || !this.detail) {
      return;
    }
    const width = Math.max(1, this.detail.bbox.width);
    const deltaMs = -((event.clientX - this.pan.x) / width) * this.windowMs;
    this.placeWindow(this.pan.start + deltaMs);
  };

  private readonly onPointerUp = (): void => {
    if (!this.pan) {
      return;
    }
    this.pan = null;
  };
}
