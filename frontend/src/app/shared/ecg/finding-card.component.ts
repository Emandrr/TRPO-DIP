import { Component, ElementRef, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild, inject } from '@angular/core';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { EcgAnomaly } from '../../core/api/api.models';
import { EcgApiService } from '../../core/api/ecg-api.service';
import { RU } from '../../core/i18n/ru';
import { offsetStamp } from '../format/clinical';
import { anomalyTitle, findingHeartRate } from './anomaly-rank';

let queue: Promise<void> = Promise.resolve();

@Component({
  selector: 'app-finding-card',
  imports: [MatCheckboxModule],
  templateUrl: './finding-card.component.html',
  styleUrl: './finding-card.component.scss',
})
export class FindingCardComponent implements OnInit, OnDestroy {
  @Input({ required: true }) recordId!: string;
  @Input({ required: true }) item!: EcgAnomaly;
  @Input() index = 1;
  @Input() durationMs = 0;
  @Input() heartRate: number | null = null;
  @Input() selectable = false;
  @Input() selected = false;
  @Output() readonly toggled = new EventEmitter<boolean>();
  @Output() readonly opened = new EventEmitter<void>();

  @ViewChild('strip', { static: true }) stripEl!: ElementRef<HTMLCanvasElement>;

  readonly t = RU;
  readonly titleOf = anomalyTitle;
  readonly stamp = offsetStamp;
  private readonly api = inject(EcgApiService);
  private alive = true;

  ngOnInit(): void {
    const from = Math.max(0, this.item.startMs);
    const to = Math.min(this.durationMs || from + 10_000, from + 10_000);
    queue = queue.then(
      () =>
        new Promise<void>((resolve) => {
          if (!this.alive) {
            resolve();
            return;
          }
          this.api.getSignal(this.recordId, from, Math.max(to, from + 4), 500).subscribe({
            next: (points) => {
              if (this.alive) {
                this.draw(points.map((point) => (point.minUv + point.maxUv) / 2));
              }
              resolve();
            },
            error: () => resolve(),
          });
        }),
    );
  }

  ngOnDestroy(): void {
    this.alive = false;
  }

  heartText(): string {
    const value = findingHeartRate(this.item, this.heartRate);
    return value == null ? '—' : String(value);
  }

  valueText(): string {
    const min = this.item.valueMin ?? this.item.valueMax;
    const max = this.item.valueMax ?? this.item.valueMin;
    if (min == null || max == null) {
      return '';
    }
    const left = formatNumber(min);
    const right = formatNumber(max);
    const body = left === right ? left : `${left}–${right}`;
    return this.item.unit ? `${body} ${this.item.unit}` : body;
  }

  markLeft(): number {
    if (this.durationMs <= 0) {
      return 0;
    }
    return Math.min(100, (this.item.startMs / this.durationMs) * 100);
  }

  markWidth(): number {
    if (this.durationMs <= 0) {
      return 1;
    }
    const width = ((this.item.endMs - this.item.startMs) / this.durationMs) * 100;
    return Math.min(100 - this.markLeft(), Math.max(0.4, width));
  }

  private draw(values: number[]): void {
    const canvas = this.stripEl.nativeElement;
    const width = Math.max(280, canvas.clientWidth || 640);
    const height = 72;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = '100%';
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff0f2';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#f09aa6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 12) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    ctx.moveTo(0, height / 2 + 0.5);
    ctx.lineTo(width, height / 2 + 0.5);
    ctx.stroke();
    if (values.length < 2) {
      return;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const baseline = sorted[Math.floor(sorted.length / 2)] ?? 0;
    let peak = 80;
    for (const value of values) {
      peak = Math.max(peak, Math.abs(value - baseline));
    }
    ctx.beginPath();
    ctx.strokeStyle = '#1b3a6b';
    ctx.lineWidth = 1.4;
    values.forEach((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height / 2 - ((value - baseline) / peak) * (height / 2 - 6);
      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
  }
}

function formatNumber(value: number): string {
  const text = Math.abs(value) >= 100 ? String(Math.round(value)) : String(Math.round(value * 100) / 100);
  return text.replace('.', ',');
}
