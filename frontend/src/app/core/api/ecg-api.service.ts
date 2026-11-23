import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { Device, DownsampledPoint, EcgMark, EcgRecord, EcgReport } from './api.models';

@Injectable({ providedIn: 'root' })
export class EcgApiService {
  private readonly http = inject(HttpClient);

  listRecords(): Observable<EcgRecord[]> {
    return this.http.get<EcgRecord[]>('/api/v1/ecg-records');
  }

  getRecord(id: string): Observable<EcgRecord> {
    return this.http.get<EcgRecord>(`/api/v1/ecg-records/${id}`);
  }

  getReport(id: string): Observable<EcgReport> {
    return this.http.get<EcgReport>(`/api/v1/ecg-records/${id}/report`);
  }

  downloadReportPdf(id: string, anomalyIds?: string[]): Observable<Blob> {
    const params: Record<string, string | string[]> = {};
    if (anomalyIds) {
      params['ids'] = anomalyIds;
    }
    return this.http.get(`/api/v1/ecg-records/${id}/report.pdf`, { params, responseType: 'blob' });
  }

  getSignal(id: string, fromMs: number, toMs: number, maxPoints = 2000): Observable<DownsampledPoint[]> {
    return this.http.get<DownsampledPoint[]>(`/api/v1/ecg-records/${id}/signal`, {
      params: {
        fromMs: String(Math.round(fromMs)),
        toMs: String(Math.round(toMs)),
        maxPoints: String(maxPoints),
      },
    });
  }

  listDevices(): Observable<Device[]> {
    return this.http.get<Device[]>('/api/v1/devices');
  }

  upload(deviceId: string, file: File, useNeuralNetwork = false): Observable<{ recordId: string }> {
    const form = new FormData();
    form.append('deviceId', deviceId);
    form.append('file', file, file.name);
    return this.http.post<{ recordId: string }>('/api/v1/ecg-records', form, {
      params: { useNeuralNetwork: String(useNeuralNetwork) },
    });
  }

  acceptReport(recordId: string, comment?: string | null): Observable<void> {
    return this.http.post<void>(`/api/v1/ecg-records/${recordId}/report/accept`, { comment: comment ?? null });
  }

  rejectReport(recordId: string, comment?: string | null): Observable<void> {
    return this.http.post<void>(`/api/v1/ecg-records/${recordId}/report/reject`, { comment: comment ?? null });
  }

  reanalyze(recordId: string, useNeuralNetwork = false): Observable<void> {
    return this.http.post<void>(`/api/v1/ecg-records/${recordId}/reanalyze`, null, {
      params: { useNeuralNetwork: String(useNeuralNetwork) },
    });
  }

  listMarks(recordId: string): Observable<EcgMark[]> {
    return this.http.get<EcgMark[]>(`/api/v1/ecg-records/${recordId}/marks`);
  }

  createMark(
    recordId: string,
    body: { startMs: number; endMs: number; label: string; note?: string | null },
  ): Observable<EcgMark> {
    return this.http.post<EcgMark>(`/api/v1/ecg-records/${recordId}/marks`, body);
  }

  deleteMark(recordId: string, markId: string): Observable<void> {
    return this.http.delete<void>(`/api/v1/ecg-records/${recordId}/marks/${markId}`);
  }
}
