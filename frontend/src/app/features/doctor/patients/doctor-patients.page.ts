import { DatePipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { AssignedPatient } from '../../../core/api/api.models';
import { DoctorApiService } from '../../../core/api/doctor-api.service';
import { RU } from '../../../core/i18n/ru';
import { matchesQuery, personName } from '../../../shared/format/clinical';

@Component({
  selector: 'app-doctor-patients-page',
  imports: [MatCardModule, MatTableModule, MatButtonModule, MatFormFieldModule, MatInputModule, RouterLink, DatePipe],
  templateUrl: './doctor-patients.page.html',
  styleUrl: './doctor-patients.page.scss',
})
export class DoctorPatientsPage implements OnInit {
  readonly t = RU;
  private readonly api = inject(DoctorApiService);
  readonly patients = signal<AssignedPatient[]>([]);
  readonly query = signal('');
  readonly loading = signal(true);
  readonly columns = ['fio', 'email', 'consent', 'assignedAt', 'actions'];
  readonly visible = computed(() =>
    this.patients().filter((row) => matchesQuery(this.query(), this.fio(row), row.email)),
  );

  ngOnInit(): void {
    this.api.listPatients().subscribe({
      next: (items) => {
        this.patients.set(items);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  fio(p: AssignedPatient): string {
    return personName(p.lastName, p.firstName, p.middleName);
  }
}
