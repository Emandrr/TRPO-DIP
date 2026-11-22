import { DatePipe } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { EcgRecord } from '../../../core/api/api.models';
import { EcgApiService } from '../../../core/api/ecg-api.service';
import { RU } from '../../../core/i18n/ru';
import { matchesQuery, recordStatusLabel, recordingDuration } from '../../../shared/format/clinical';

@Component({
  selector: 'app-patient-ecg-page',
  imports: [MatCardModule, MatTableModule, MatButtonModule, MatFormFieldModule, MatInputModule, RouterLink, DatePipe],
  templateUrl: './patient-ecg.page.html',
  styleUrl: './patient-ecg.page.scss',
})
export class PatientEcgPage implements OnInit, OnDestroy {
  readonly t = RU;
  private readonly api = inject(EcgApiService);
  readonly records = signal<EcgRecord[]>([]);
  readonly query = signal('');
  readonly loading = signal(true);
  readonly statusLabel = recordStatusLabel;
  readonly columns = ['filename', 'interval', 'duration', 'status', 'actions'];
  readonly visible = computed(() =>
    this.records().filter((row) =>
      matchesQuery(this.query(), row.originalFilename, recordStatusLabel(row.status)),
    ),
  );
  private timer: number | null = null;

  ngOnInit(): void {
    this.reload();
    this.timer = window.setInterval(() => this.reload(true), 3000);
  }

  ngOnDestroy(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
    }
  }

  onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  duration(row: EcgRecord): string {
    return recordingDuration(row.startedAt, row.endedAt);
  }

  private reload(silent = false): void {
    if (!silent) {
      this.loading.set(true);
    }
    this.api.listRecords().subscribe({
      next: (items) => {
        this.records.set(items);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }
}
