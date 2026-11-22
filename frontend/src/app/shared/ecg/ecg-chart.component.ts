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
import 'uplot/dist/uPlot.min.css';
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
  @Input() anomalies: EcgAnomaly[] = [];
  @Input() gaps: EcgGap[] = [];

  @ViewChild('overviewEl', { static: true }) overviewEl!: ElementRef<HTMLDivElement>;
  @ViewChild('detailEl', { static: true }) detailEl!: ElementRef<HTMLDivElement>;

  readonly t = RU;
  private readonly api = inject(EcgApiService);
  private overview: uPlot | null = null;
  private detail: uPlot | null = null;
  private overviewPoints: DownsampledPoint[] = [];
  private detailPoints: DownsampledPoint[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private pan: { x: number; start: number } | null = null;

  private readonly overviewHeight = 160;
  private readonly detailHeight = 560;
  private windowStartMs = 0;
  private windowMs = 2_000;
  private detailToken = 0;

  readonly amplitudeMv = signal(0);
  readonly amplitudeChoices = [0.5, 1, 2, 5];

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
    this.placeWindow(this.windowStartMs + direction * this.windowMs * 0.4);
    this.loadDetail();
  }

  zoom(factor: number): void {
    const next = this.clampWindow(this.windowMs * factor);
    const center = this.windowStartMs + this.windowMs / 2;
    this.windowMs = next;
    this.placeWindow(center - next / 2);
    this.loadDetail();
  }

  setWindow(seconds: number): void {
    const center = this.windowStartMs + this.windowMs / 2;
    this.windowMs = this.clampWindow(seconds * 1000);
    this.placeWindow(center - this.windowMs / 2);
    this.loadDetail();
  }

  setAmplitude(mv: number): void {
    this.amplitudeMv.set(mv);
    this.detail?.setScale('y', this.detailRange(this.detailPoints));
  }

  timePresets(): number[] {
    const seconds = this.durationMs / 1000;
    const presets = [1, 2, 5, 10, 30].filter((value) => value <= seconds + 0.05);
    return presets.length > 0 ? presets : [Math.max(1, Math.round(seconds) || 1)];
  }

  timeOn(seconds: number): boolean {
    return Math.abs(this.windowMs - seconds * 1000) < 150;
  }

  toggleMark(): void {
    this.marking.update((on) => !on);
    this.paintDetail();
  }

  jump(startMs: number, endMs: number): void {
    const pad = Math.max(500, (endMs - startMs) * 0.35);
    const span = this.clampWindow(endMs - startMs + pad * 2);
    this.windowMs = span;
    this.placeWindow(startMs - pad);
    this.loadDetail();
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
    return this.axisLabel(ms / 1000);
  }

  private bootstrap(): void {
    if (!this.recordId || this.durationMs <= 0) {
      return;
    }
    this.overview?.destroy();
    this.overview = null;
    this.detail?.destroy();
    this.detail = null;
    this.amplitudeMv.set(0);
    this.windowMs = this.clampWindow(Math.min(2_000, this.durationMs));
    this.windowStartMs = 0;
    this.draft.set(null);
    this.syncLabel();
    this.api.listMarks(this.recordId).subscribe({
      next: (items) => this.saved.set(items),
      error: () => this.saved.set([]),
    });
    this.loadOverview();
    this.loadDetail();
  }

  private loadOverview(): void {
    this.loading.set(true);
    this.api.getSignal(this.recordId, 0, this.durationMs, 3000).subscribe({
      next: (points) => {
        this.paintOverview(points);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  private loadDetail(): void {
    const token = ++this.detailToken;
    const from = this.windowStartMs;
    const to = Math.min(this.durationMs, from + this.windowMs);
    this.api.getSignal(this.recordId, from, to, 2500).subscribe({
      next: (points) => {
        if (token !== this.detailToken) {
          return;
        }
        this.detailPoints = points;
        this.paintDetail();
      },
    });
  }

  private paintOverview(points: DownsampledPoint[]): void {
    this.overviewPoints = points;
    const data = this.seriesData(points);
    if (this.overview) {
      this.overview.setData(data);
      this.overview.redraw();
      return;
    }
    const width = this.plotWidth(this.overviewEl.nativeElement);
    this.overview = new uPlot(
      {
        width,
        height: this.overviewHeight,
        series: [{}, { stroke: '#0a7a3d', width: 1.25, points: { show: false } }],
        scales: {
          x: { time: false, min: 0, max: Math.max(this.durationMs / 1000, 0.001) },
          y: this.fittedRange(points),
        },
        axes: [this.timeAxis(), { show: false }],
        legend: { show: false },
        cursor: { drag: { x: true, y: false, setScale: false }, points: { show: false }, y: false },
        hooks: {
          draw: [((u: uPlot) => this.drawOverview(u))],
          setSelect: [
            (u) => {
              const left = u.select.left;
              const widthPx = u.select.width;
              u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
              if (widthPx < 4) {
                this.placeWindow(u.posToVal(left, 'x') * 1000 - this.windowMs / 2);
              } else {
                const start = u.posToVal(left, 'x') * 1000;
                const end = u.posToVal(left + widthPx, 'x') * 1000;
                const from = Math.min(start, end);
                const span = Math.abs(end - start);
                this.windowMs = this.clampWindow(span);
                this.placeWindow(from);
              }
              this.loadDetail();
            },
          ],
        },
      },
      data,
      this.overviewEl.nativeElement,
    );
  }

  private paintDetail(): void {
    const from = this.windowStartMs / 1000;
    const to = (this.windowStartMs + this.windowMs) / 1000;
    const points = this.detailPoints;
    const data = this.seriesData(points);
    const marking = this.marking();
    this.detail?.destroy();
    this.detail = new uPlot(
      {
        width: this.plotWidth(this.detailEl.nativeElement),
        height: this.detailHeight,
        series: [{}, { stroke: '#0a7a3d', width: 2.4, points: { show: false } }],
        scales: { x: { time: false, min: from, max: to }, y: this.detailRange(points) },
        axes: [this.timeAxis(), { size: 54, space: 30 }],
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
    return {
      space: 80,
      values: (_u, splits) => splits.map((value) => this.axisLabel(value)),
    };
  }

  private drawOverview(u: uPlot): void {
    this.strokeEnvelope(u, this.overviewPoints);
    this.shade(u, this.windowStartMs, this.windowStartMs + this.windowMs, 'rgba(10, 122, 61, 0.16)');
  }

  private drawDetailMarks(u: uPlot): void {
    this.strokeEnvelope(u, this.detailPoints);
    for (const gap of this.gaps) {
      this.shade(u, gap.startMs, gap.endMs, 'rgba(120, 120, 120, 0.16)');
    }
    for (const item of this.anomalies) {
      this.shade(u, item.startMs, item.endMs, 'rgba(25, 118, 210, 0.07)');
      this.shade(u, item.startMs, item.endMs, 'rgba(25, 118, 210, 0.9)', 10);
    }
    for (const mark of this.saved()) {
      this.shade(u, mark.startMs, mark.endMs, 'rgba(198, 40, 40, 0.08)');
      this.shade(u, mark.startMs, mark.endMs, 'rgba(198, 40, 40, 0.9)', 10);
    }
    const draft = this.draft();
    if (draft) {
      this.shade(u, draft.startMs, draft.endMs, 'rgba(198, 40, 40, 0.16)');
      this.shade(u, draft.startMs, draft.endMs, 'rgba(198, 40, 40, 0.95)', 10);
    }
  }

  private drawGrid(u: uPlot): void {
    const ctx = u.ctx;
    const xMin = u.scales['x'].min ?? 0;
    const xMax = u.scales['x'].max ?? 1;
    const yMin = u.scales['y'].min ?? -500;
    const yMax = u.scales['y'].max ?? 500;
    const xStep = xMax - xMin <= 5 ? 0.2 : 1;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = '#f3e4e4';
    ctx.lineWidth = 1;
    for (let x = Math.ceil(xMin / xStep) * xStep; x <= xMax + 1e-6; x += xStep) {
      const px = Math.round(u.valToPos(x, 'x', true)) + 0.5;
      ctx.moveTo(px, u.bbox.top);
      ctx.lineTo(px, u.bbox.top + u.bbox.height);
    }
    const yStep = 250;
    for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax + 1e-6; y += yStep) {
      const py = Math.round(u.valToPos(y, 'y', true)) + 0.5;
      ctx.moveTo(u.bbox.left, py);
      ctx.lineTo(u.bbox.left + u.bbox.width, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  private seriesData(points: DownsampledPoint[]): uPlot.AlignedData {
    return [points.map((p) => p.offsetMs / 1000), points.map((p) => (p.minUv + p.maxUv) / 2)];
  }

  private detailRange(points: DownsampledPoint[]): { min: number; max: number } {
    const mv = this.amplitudeMv();
    if (mv <= 0) {
      return this.fittedRange(points);
    }
    const half = (mv * 1000) / 2;
    const center = this.baseline(points);
    return { min: center - half, max: center + half };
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

  private strokeEnvelope(u: uPlot, points: DownsampledPoint[]): void {
    if (points.length === 0) {
      return;
    }
    const ctx = u.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = '#0a7a3d';
    ctx.lineWidth = 1;
    const left = u.bbox.left;
    const right = left + u.bbox.width;
    for (const point of points) {
      const x = u.valToPos(point.offsetMs / 1000, 'x', true);
      if (x < left || x > right) {
        continue;
      }
      ctx.moveTo(x, u.valToPos(point.minUv, 'y', true));
      ctx.lineTo(x, u.valToPos(point.maxUv, 'y', true));
    }
    ctx.stroke();
    ctx.restore();
  }

  private shade(u: uPlot, startMs: number, endMs: number, color: string, bandPx = 0): void {
    const x0 = u.valToPos(startMs / 1000, 'x', true);
    const x1 = u.valToPos(endMs / 1000, 'x', true);
    const left = Math.max(u.bbox.left, Math.min(x0, x1));
    const right = Math.min(u.bbox.left + u.bbox.width, Math.max(x0, x1));
    if (right <= left) {
      return;
    }
    u.ctx.fillStyle = color;
    u.ctx.fillRect(left, u.bbox.top, right - left, bandPx > 0 ? bandPx : u.bbox.height);
  }

  private placeWindow(startMs: number): void {
    const maxStart = Math.max(0, this.durationMs - this.windowMs);
    this.windowStartMs = Math.min(Math.max(0, startMs), maxStart);
    this.detail?.setScale('x', {
      min: this.windowStartMs / 1000,
      max: (this.windowStartMs + this.windowMs) / 1000,
    });
    this.overview?.redraw();
    this.syncLabel();
  }

  private clampWindow(ms: number): number {
    const min = Math.min(1_000, Math.max(this.durationMs, 1));
    const max = Math.max(min, Math.min(this.durationMs, 120_000));
    return Math.min(max, Math.max(min, ms));
  }

  private syncLabel(): void {
    const end = Math.min(this.durationMs, this.windowStartMs + this.windowMs);
    this.rangeLabel.set(`${this.axisLabel(this.windowStartMs / 1000)} – ${this.axisLabel(end / 1000)}`);
  }

  private axisLabel(sec: number): string {
    const value = Math.max(0, sec);
    if (this.durationMs <= 180_000) {
      const minutes = Math.floor(value / 60);
      const seconds = value - minutes * 60;
      const precise = this.windowMs <= 15_000;
      const text = precise ? seconds.toFixed(1) : String(Math.round(seconds));
      if (minutes === 0) {
        return `${text} с`;
      }
      return `${minutes}:${text.padStart(precise ? 4 : 2, '0')}`;
    }
    const whole = Math.floor(value);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const seconds = whole % 60;
    const clock = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    return hours > 0 ? `${hours}:${clock}` : clock;
  }

  private plotWidth(el: HTMLElement): number {
    return Math.max(320, el.clientWidth || el.parentElement?.clientWidth || 800);
  }

  private resize(): void {
    const width = this.plotWidth(this.overviewEl.nativeElement);
    this.overview?.setSize({ width, height: this.overviewHeight });
    this.detail?.setSize({ width, height: this.detailHeight });
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.zoom(event.deltaY > 0 ? 1.25 : 0.8);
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
    this.loadDetail();
  };
}
