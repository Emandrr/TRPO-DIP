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

  private windowStartMs = 0;
  private windowMs = 10_000;
  private detailToken = 0;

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
    this.windowMs = this.clampWindow(Math.min(10_000, this.durationMs));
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
        height: 120,
        series: [{}, { stroke: '#0a7a3d', width: 1, points: { show: false } }],
        scales: {
          x: { time: false, min: 0, max: Math.max(this.durationMs / 1000, 0.001) },
          y: this.yRange(points),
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
        height: 260,
        series: [{}, { stroke: '#0a7a3d', width: 1.5, points: { show: false } }],
        scales: { x: { time: false, min: from, max: to }, y: this.yRange(points) },
        axes: [this.timeAxis(), { size: 54, space: 30 }],
        legend: { show: false },
        cursor: {
          drag: { x: marking, y: false, setScale: false },
          points: { show: false },
          y: false,
        },
        hooks: {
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
      this.shade(u, gap.startMs, gap.endMs, 'rgba(120, 120, 120, 0.18)');
    }
    for (const item of this.anomalies) {
      this.shade(u, item.startMs, item.endMs, 'rgba(25, 118, 210, 0.12)');
    }
    for (const mark of this.saved()) {
      this.shade(u, mark.startMs, mark.endMs, 'rgba(198, 40, 40, 0.18)');
    }
    const draft = this.draft();
    if (draft) {
      this.shade(u, draft.startMs, draft.endMs, 'rgba(198, 40, 40, 0.32)');
    }
  }

  private seriesData(points: DownsampledPoint[]): uPlot.AlignedData {
    return [points.map((p) => p.offsetMs / 1000), points.map((p) => (p.minUv + p.maxUv) / 2)];
  }

  private yRange(points: DownsampledPoint[]): { min: number; max: number } {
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
    const pad = (max - min) * 0.08;
    return { min: min - pad, max: max + pad };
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
    const min = Math.min(2_000, Math.max(this.durationMs, 1));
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
    this.overview?.setSize({ width, height: 120 });
    this.detail?.setSize({ width, height: 260 });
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
