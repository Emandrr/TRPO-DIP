import { Component, Input } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { EcgReport } from '../../core/api/api.models';
import { RU } from '../../core/i18n/ru';

@Component({
  selector: 'app-ecg-insights',
  imports: [MatCardModule],
  templateUrl: './ecg-insights.component.html',
  styleUrl: './ecg-insights.component.scss',
})
export class EcgInsightsComponent {
  readonly t = RU;
  @Input({ required: true }) report!: EcgReport;

  stateLabel(code: string): string {
    switch (code) {
      case 'Brady':
        return 'Брадикардия';
      case 'Tachy':
        return 'Тахикардия';
      case 'Normal':
        return 'Норма';
      default:
        return code;
    }
  }

  percent(value: number): string {
    return `${(value * 100).toFixed(1)} %`;
  }

  num(value: number | null, digits = 1): string {
    return value == null ? '—' : value.toFixed(digits);
  }

  get predictions() {
    return this.report.predictions ?? [];
  }
}
