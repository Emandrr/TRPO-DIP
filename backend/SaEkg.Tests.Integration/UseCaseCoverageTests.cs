using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using DotNet.Testcontainers.Builders;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using SaEkg.Application.Auth;
using SaEkg.Application.Csv;
using SaEkg.Application.Devices;
using SaEkg.Application.Ecg;
using SaEkg.Application.Medical;
using SaEkg.Domain.Entities;
using SaEkg.Domain.Enums;
using SaEkg.Infrastructure.Persistence;
using Testcontainers.PostgreSql;
using Xunit;

namespace SaEkg.Tests.Integration;

public sealed class UseCaseCoverageTests : IAsyncLifetime
{
    private PostgreSqlContainer? _postgres;
    private WebApplicationFactory<Program>? _factory;

    public async Task InitializeAsync()
    {
        try
        {
            _postgres = new PostgreSqlBuilder("postgres:16-alpine")
                .WithDatabase("saekg")
                .WithUsername("saekg")
                .WithPassword("saekg")
                .Build();
            await _postgres.StartAsync();
        }
        catch (DockerUnavailableException)
        {
            _postgres = null;
            return;
        }

        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Testing");
            builder.UseSetting("ConnectionStrings:Postgres", _postgres!.GetConnectionString());
            builder.UseSetting("DuckDb:Path", Path.Combine(Path.GetTempPath(), $"saekg-{Guid.NewGuid():N}.duckdb"));
            builder.UseSetting("Jwt:SigningKey", "test-signing-key-which-is-long-enough-123456");
            builder.UseSetting("Security:EnforceInternalNetworkCheck", "false");
        });
    }

    public async Task DisposeAsync()
    {
        if (_factory is not null)
        {
            await _factory.DisposeAsync();
        }

        if (_postgres is not null)
        {
            await _postgres.DisposeAsync();
        }
    }

    [SkippableFact]
    public async Task AU01_register_returns_tokens_role_and_id_AU02_duplicate_is_conflict()
    {
        Skip.If(_factory is null, "Docker is not available");
        var client = _factory!.CreateClient();
        var email = $"p_{Guid.NewGuid():N}@example.com";

        var register = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, "Password1"));
        register.StatusCode.Should().Be(HttpStatusCode.OK);
        var tokens = await register.Content.ReadFromJsonAsync<TokenResponse>();
        tokens!.AccessToken.Should().NotBeNullOrWhiteSpace();
        tokens.RefreshToken.Should().NotBeNullOrWhiteSpace();
        tokens.UserId.Should().NotBe(Guid.Empty);
        tokens.Role.Should().Be(UserRole.Patient);
        tokens.MustChangePassword.Should().BeFalse();

        var again = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, "Password1"));
        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    [SkippableFact]
    public async Task AU07_doctor_must_change_password_before_workplace()
    {
        Skip.If(_factory is null, "Docker is not available");
        var admin = await CreateAdminClientAsync();
        var email = $"doc_{Guid.NewGuid():N}@example.com";
        var create = await admin.PostAsJsonAsync("/api/v1/admin/users", new CreateStaffUserRequest(email, UserRole.Doctor));
        create.StatusCode.Should().Be(HttpStatusCode.Created);
        var staff = await create.Content.ReadFromJsonAsync<CreatedStaffUserResponse>();

        var doctor = _factory!.CreateClient();
        var login = await doctor.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, staff!.TemporaryPassword));
        login.StatusCode.Should().Be(HttpStatusCode.OK);
        var tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
        tokens!.MustChangePassword.Should().BeTrue();
        doctor.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);

        var blocked = await doctor.GetAsync("/api/v1/doctor/patients");
        blocked.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var change = await doctor.PostAsJsonAsync(
            "/api/v1/auth/change-password",
            new ChangePasswordRequest(staff.TemporaryPassword, "DoctorPass1"));
        change.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var again = await _factory.CreateClient().PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, "DoctorPass1"));
        again.StatusCode.Should().Be(HttpStatusCode.OK);
        var fresh = await again.Content.ReadFromJsonAsync<TokenResponse>();
        fresh!.MustChangePassword.Should().BeFalse();
    }

    [SkippableFact]
    public async Task AD01_temp_password_pdf_is_issued_once()
    {
        Skip.If(_factory is null, "Docker is not available");
        var admin = await CreateAdminClientAsync();
        var email = $"pdf_{Guid.NewGuid():N}@example.com";
        var create = await admin.PostAsJsonAsync("/api/v1/admin/users", new CreateStaffUserRequest(email, UserRole.Doctor));
        create.StatusCode.Should().Be(HttpStatusCode.Created);
        var staff = await create.Content.ReadFromJsonAsync<CreatedStaffUserResponse>();

        var first = await admin.GetAsync($"/api/v1/admin/users/{staff!.User.Id}/temp-password.pdf");
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        var bytes = await first.Content.ReadAsByteArrayAsync();
        bytes.Length.Should().BeGreaterThan(100);
        Encoding.ASCII.GetString(bytes, 0, 4).Should().Be("%PDF");

        var second = await admin.GetAsync($"/api/v1/admin/users/{staff.User.Id}/temp-password.pdf");
        second.StatusCode.Should().Be(HttpStatusCode.Gone);
    }

    [SkippableFact]
    public async Task AD04_blocked_patient_cannot_read_records()
    {
        Skip.If(_factory is null, "Docker is not available");
        var client = _factory!.CreateClient();
        var email = $"p_{Guid.NewGuid():N}@example.com";
        var register = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, "Password1"));
        var tokens = await register.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);

        var admin = await CreateAdminClientAsync();
        var block = await admin.PostAsync($"/api/v1/admin/users/{tokens.UserId}/block", null);
        block.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var denied = await client.GetAsync("/api/v1/ecg-records");
        denied.StatusCode.Should().BeOneOf(HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden);
    }

    [SkippableFact]
    public async Task LK04_upload_with_31_percent_errors_is_check_12()
    {
        Skip.If(_factory is null, "Docker is not available");
        var (patientId, patient) = await RegisterPatientAsync();
        await GrantConsentAsync(patientId);
        var deviceId = await CreateDeviceAsAdminAsync();
        using var csv = BuildErrorCsv(2500, 775);
        var response = await PostUploadAsync(patient, deviceId, csv);
        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        doc.RootElement.GetProperty("code").GetString().Should().Be("CSV_CHECK_FAILED");
        doc.RootElement.GetProperty("details").GetProperty("check").GetInt32().Should().Be(12);
    }

    [SkippableFact]
    public async Task HR06_LK01_VR01_analysis_finishes_and_report_opens_after_accept()
    {
        Skip.If(_factory is null, "Docker is not available");
        var (patientId, patient) = await RegisterPatientAsync();
        var (doctorId, doctor) = await CreateDoctorAsync();
        var admin = await CreateAdminClientAsync();
        (await admin.PostAsync($"/api/v1/admin/patients/{patientId}/consent", null)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await admin.PutAsJsonAsync("/api/v1/admin/assignments", new AssignmentRequest(doctorId, patientId)))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await doctor.PutAsJsonAsync(
            $"/api/v1/medical-cards/{patientId}",
            new UpsertMedicalCardRequest("Иванов", "Иван", "Иванович", "15.03.1990", "мужской")))
            .StatusCode.Should().Be(HttpStatusCode.OK);

        var deviceId = await CreateDeviceAsAdminAsync();
        using var csv = EcgCsvGenerator.Generate(TimeSpan.FromSeconds(10), heartRateBpm: 72);
        var upload = await PostUploadAsync(patient, deviceId, csv);
        upload.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var created = await upload.Content.ReadFromJsonAsync<EcgUploadAcceptedResponse>();

        var record = await WaitStatusAsync(patient, created!.RecordId);
        record.Status.Should().Be(EcgRecordStatus.Done, record.FailureCode);

        (await patient.GetAsync($"/api/v1/ecg-records/{created.RecordId}/report")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
        var doctorReport = await doctor.GetAsync($"/api/v1/ecg-records/{created.RecordId}/report");
        doctorReport.StatusCode.Should().Be(HttpStatusCode.OK);
        var before = await doctorReport.Content.ReadFromJsonAsync<EcgReportDto>();
        before!.Model.Should().NotBeNull();
        before.Predictions.Should().BeEmpty();

        var accept = await doctor.PostAsJsonAsync(
            $"/api/v1/ecg-records/{created.RecordId}/report/accept",
            new { comment = "ok" });
        accept.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await patient.GetAsync($"/api/v1/ecg-records/{created.RecordId}/report")).StatusCode
            .Should().Be(HttpStatusCode.OK);

        var reanalyze = await doctor.PostAsync(
            $"/api/v1/ecg-records/{created.RecordId}/reanalyze?useNeuralNetwork=true",
            null);
        reanalyze.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var again = await WaitStatusAsync(patient, created.RecordId);
        again.Status.Should().Be(EcgRecordStatus.Done, again.FailureCode);
        var withNetwork = await doctor.GetAsync($"/api/v1/ecg-records/{created.RecordId}/report");
        var predicted = await withNetwork.Content.ReadFromJsonAsync<EcgReportDto>();
        predicted!.Predictions.Should().NotBeEmpty();
    }

    [SkippableFact]
    public async Task Append_second_csv_shorter_than_a_day_extends_the_record()
    {
        Skip.If(_factory is null, "Docker is not available");
        var (patientId, patient) = await RegisterPatientAsync();
        await GrantConsentAsync(patientId);
        await SeedSexAsync(patientId);
        var deviceId = await CreateDeviceAsAdminAsync();
        using var first = EcgCsvGenerator.Generate(TimeSpan.FromSeconds(10));
        var upload = await PostUploadAsync(patient, deviceId, first);
        upload.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var created = await upload.Content.ReadFromJsonAsync<EcgUploadAcceptedResponse>();
        (await WaitStatusAsync(patient, created!.RecordId)).Status.Should().Be(EcgRecordStatus.Done);

        using var second = EcgCsvGenerator.Generate(
            TimeSpan.FromSeconds(10),
            startedAt: new DateTime(2026, 1, 1, 8, 0, 10));
        var append = await PostUploadAsync(patient, deviceId, second, $"/api/v1/ecg-records/{created!.RecordId}/append");
        append.StatusCode.Should().Be(HttpStatusCode.Accepted);

        var record = await WaitStatusAsync(patient, created.RecordId);
        record.SampleCount.Should().Be(5000);
        record.Status.Should().Be(EcgRecordStatus.Done, record.FailureCode);
    }

    private async Task<EcgRecordDto> WaitStatusAsync(HttpClient client, Guid recordId)
    {
        var deadline = DateTime.UtcNow.AddSeconds(180);
        EcgRecordDto? record = null;
        while (DateTime.UtcNow < deadline)
        {
            var get = await client.GetAsync($"/api/v1/ecg-records/{recordId}");
            get.EnsureSuccessStatusCode();
            record = await get.Content.ReadFromJsonAsync<EcgRecordDto>();
            if (record!.Status is EcgRecordStatus.Done or EcgRecordStatus.Failed)
            {
                return record;
            }

            await Task.Delay(1000);
        }

        return record!;
    }

    private async Task<(Guid PatientId, HttpClient Client)> RegisterPatientAsync()
    {
        var client = _factory!.CreateClient();
        var email = $"p_{Guid.NewGuid():N}@example.com";
        var reg = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, "Password1"));
        reg.EnsureSuccessStatusCode();
        var tokens = await reg.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        return (tokens.UserId, client);
    }

    private async Task<(Guid DoctorId, HttpClient Client)> CreateDoctorAsync()
    {
        var admin = await CreateAdminClientAsync();
        var email = $"doc_{Guid.NewGuid():N}@example.com";
        var create = await admin.PostAsJsonAsync("/api/v1/admin/users", new CreateStaffUserRequest(email, UserRole.Doctor));
        create.EnsureSuccessStatusCode();
        var created = await create.Content.ReadFromJsonAsync<CreatedStaffUserResponse>();
        var client = _factory!.CreateClient();
        var login = await client.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, created!.TemporaryPassword));
        login.EnsureSuccessStatusCode();
        var tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        var change = await client.PostAsJsonAsync(
            "/api/v1/auth/change-password",
            new ChangePasswordRequest(created.TemporaryPassword, "DoctorPass1"));
        change.EnsureSuccessStatusCode();
        login = await client.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, "DoctorPass1"));
        tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        return (created.User.Id, client);
    }

    private async Task<HttpClient> CreateAdminClientAsync()
    {
        var email = $"admin_{Guid.NewGuid():N}@example.com";
        const string password = "AdminPass1";
        using (var scope = _factory!.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<SaEkgDbContext>();
            var hasher = scope.ServiceProvider.GetRequiredService<PasswordHasher<User>>();
            var user = new User
            {
                Id = Guid.NewGuid(),
                Email = email,
                Role = UserRole.Admin,
                CreatedAt = DateTimeOffset.UtcNow,
                UpdatedAt = DateTimeOffset.UtcNow
            };
            user.PasswordHash = hasher.HashPassword(user, password);
            db.Users.Add(user);
            await db.SaveChangesAsync();
        }

        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, password));
        login.EnsureSuccessStatusCode();
        var tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        return client;
    }

    private async Task SeedSexAsync(Guid patientId)
    {
        using var scope = _factory!.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SaEkgDbContext>();
        db.MedicalCards.Add(new MedicalCard
        {
            Id = Guid.NewGuid(),
            PatientId = patientId,
            LastName = "Иванов",
            FirstName = "Иван",
            BirthDate = new DateOnly(1990, 3, 15),
            Sex = Sex.Male
        });
        await db.SaveChangesAsync();
    }

    private async Task GrantConsentAsync(Guid patientId)
    {
        var admin = await CreateAdminClientAsync();
        (await admin.PostAsync($"/api/v1/admin/patients/{patientId}/consent", null)).EnsureSuccessStatusCode();
    }

    private async Task<Guid> CreateDeviceAsAdminAsync()
    {
        var admin = await CreateAdminClientAsync();
        var create = await admin.PostAsJsonAsync(
            "/api/v1/admin/devices",
            new CreateDeviceRequest("H1", $"SN-{Guid.NewGuid():N}"[..12], null, null));
        create.EnsureSuccessStatusCode();
        var device = await create.Content.ReadFromJsonAsync<DeviceDto>();
        return device!.Id;
    }

    private static async Task<HttpResponseMessage> PostUploadAsync(HttpClient client, Guid deviceId, Stream csv, string? url = null)
    {
        csv.Position = 0;
        using var form = new MultipartFormDataContent();
        if (url is null)
        {
            form.Add(new StringContent(deviceId.ToString()), "deviceId");
        }

        var file = new StreamContent(csv);
        file.Headers.ContentType = new MediaTypeHeaderValue("text/csv");
        form.Add(file, "file", "ecg.csv");
        return await client.PostAsync(url ?? "/api/v1/ecg-records", form);
    }

    private static MemoryStream BuildErrorCsv(int sampleCount, int errorCount)
    {
        var sb = new StringBuilder();
        sb.Append("timestamp,value,errors\n");
        var start = new DateTime(2026, 1, 1, 0, 0, 0);
        for (var i = 0; i < sampleCount; i++)
        {
            var ts = start.AddMilliseconds(i * 4);
            var errors = i < errorCount ? "Error" : "NoError";
            sb.Append($"{ts:yyyy-MM-dd HH:mm:ss.fff},100,{errors}\n");
        }

        return new MemoryStream(Encoding.UTF8.GetBytes(sb.ToString()));
    }
}
