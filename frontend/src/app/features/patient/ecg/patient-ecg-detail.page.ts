import { DatePipe } from '@angular/common';
import { Component, OnDestroy, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { EcgAnomaly, EcgRecord, EcgReport } from '../../../core/api/api.models';
import { EcgApiService } from '../../../core/api/ecg-api.service';
import { RU } from '../../../core/i18n/ru';
import { pickImportant } from '../../../shared/ecg/anomaly-rank';
import { EcgChartComponent } from '../../../shared/ecg/ecg-chart.component';
import { FindingCardComponent } from '../../../shared/ecg/finding-card.component';
import { EcgInsightsComponent } from '../../../shared/ecg/ecg-insights.component';
import {
  failureLabel,
  metric,
  patientWaitText,
  recordStatusLabel,
  recordingDuration,
  reportStatusLabel,
  unusableText,
} from '../../../shared/format/clinical';

@Component({
  selector: 'app-patient-ecg-detail-page',
  imports: [MatCardModule, MatButtonModule, RouterLink, DatePipe, EcgChartComponent, FindingCardComponent, EcgInsightsComponent],
  templateUrl: './patient-ecg-detail.page.html',
  styleUrl: './patient-ecg-detail.page.scss',
})
export class PatientEcgDetailPage implements OnInit, OnDestroy {
  readonly t = RU;
  private readonly api = inject(EcgApiService);
  private readonly route = inject(ActivatedRoute);
  readonly record = signal<EcgRecord | null>(null);
  readonly statusLabel = recordStatusLabel;
  readonly reportLabel = reportStatusLabel;
  readonly unusable = unusableText;
  readonly metric = metric;
  readonly failure = failureLabel;
  readonly waitText = patientWaitText;
  readonly findings = computed(() => pickImportant(this.report()?.anomalies ?? []));
  @ViewChild(EcgChartComponent) private chart?: EcgChartComponent;
  readonly report = signal<EcgReport | null>(null);
  private timer: number | null = null;
  id = '';

  ngOnInit(): void {
    this.id = this.route.snapshot.paramMap.get('id') ?? '';
    if (!this.id) {
      return;
    }
    this.load();
    this.timer = window.setInterval(() => this.load(true), 3000);
  }

  ngOnDestroy(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
    }
  }

  duration(row: EcgRecord): string {
    return recordingDuration(row.startedAt, row.endedAt);
  }

  durationMs(): number {
    const report = this.report();
    if (report) {
      return Math.max(0, report.durationSec * 1000);
    }
    const record = this.record();
    if (!record) {
      return 0;
    }
    const start = Date.parse(record.startedAt);
    const end = Date.parse(record.endedAt);
    return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
  }

  showAnomaly(item: EcgAnomaly): void {
    this.chart?.jumpToAnomaly(item);
  }

  downloadPdf(): void {
    const name = this.record()?.originalFilename?.replace(/\.csv$/i, '') || 'ekg-report';
    this.api.downloadReportPdf(this.id).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name}.pdf`;
        link.click();
        URL.revokeObjectURL(url);
      },
    });
  }

  private load(silent = false): void {
    this.api.getRecord(this.id).subscribe({
      next: (item) => {
        this.record.set(item);
        this.loadReport();
      },
      error: () => {
        if (!silent) {
          this.record.set(null);
        }
      },
    });
  }

  private loadReport(): void {
    this.api.getReport(this.id).subscribe({
      next: (report) => this.report.set(report),
      error: () => undefined,
    });
  }
}
