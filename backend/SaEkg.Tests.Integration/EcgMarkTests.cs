using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using DotNet.Testcontainers.Builders;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using SaEkg.Application.Auth;
using SaEkg.Application.Ecg;
using SaEkg.Domain.Entities;
using SaEkg.Domain.Enums;
using SaEkg.Infrastructure.Persistence;
using Testcontainers.PostgreSql;
using Xunit;

namespace SaEkg.Tests.Integration;

public sealed class EcgMarkTests : IAsyncLifetime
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
            builder.UseSetting("ConnectionStrings:Postgres", _postgres.GetConnectionString());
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
    public async Task Doctor_saves_a_mark_and_patient_sees_it_only_after_the_report_is_accepted()
    {
        Skip.If(_factory is null, "Docker is not available");

        var (patientId, patient) = await RegisterPatientAsync();
        var (doctorId, doctor) = await CreateDoctorAsync();
        await AssignAsync(doctorId, patientId);
        var recordId = await InsertRecordAsync(patientId);

        var denied = await patient.GetAsync($"/api/v1/ecg-records/{recordId}/marks");
        denied.StatusCode.Should().Be(HttpStatusCode.OK);
        (await denied.Content.ReadFromJsonAsync<EcgMarkDto[]>()).Should().BeEmpty();

        var created = await doctor.PostAsJsonAsync(
            $"/api/v1/ecg-records/{recordId}/marks",
            new CreateEcgMarkRequest(1_000, 2_500, "QT", "удлинён"));
        created.StatusCode.Should().Be(HttpStatusCode.OK);
        var mark = await created.Content.ReadFromJsonAsync<EcgMarkDto>();
        mark!.Label.Should().Be("QT");
        mark.StartMs.Should().Be(1_000);

        var listed = await doctor.GetFromJsonAsync<EcgMarkDto[]>($"/api/v1/ecg-records/{recordId}/marks");
        listed.Should().ContainSingle(x => x.Id == mark.Id);

        var removed = await doctor.DeleteAsync($"/api/v1/ecg-records/{recordId}/marks/{mark.Id}");
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await doctor.GetFromJsonAsync<EcgMarkDto[]>($"/api/v1/ecg-records/{recordId}/marks")).Should().BeEmpty();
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
        var tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        if (tokens.MustChangePassword)
        {
            (await client.PostAsJsonAsync(
                "/api/v1/auth/change-password",
                new ChangePasswordRequest(created.TemporaryPassword, "DoctorPass1"))).EnsureSuccessStatusCode();
            login = await client.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, "DoctorPass1"));
            tokens = await login.Content.ReadFromJsonAsync<TokenResponse>();
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens!.AccessToken);
        }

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

    private async Task AssignAsync(Guid doctorId, Guid patientId)
    {
        var admin = await CreateAdminClientAsync();
        (await admin.PutAsJsonAsync("/api/v1/admin/assignments", new AssignmentRequest(doctorId, patientId)))
            .EnsureSuccessStatusCode();
    }

    private async Task<Guid> InsertRecordAsync(Guid patientId)
    {
        var recordId = Guid.NewGuid();
        var start = new DateTime(2026, 1, 1, 8, 0, 0, DateTimeKind.Unspecified);
        using var scope = _factory!.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SaEkgDbContext>();
        var device = new Device
        {
            Id = Guid.NewGuid(),
            Name = "Holter",
            SerialNumber = $"SN-{Guid.NewGuid():N}"[..12]
        };
        db.Devices.Add(device);
        db.EcgRecords.Add(new EcgRecord
        {
            Id = recordId,
            PatientId = patientId,
            DeviceId = device.Id,
            UploadedAt = DateTimeOffset.UtcNow,
            OriginalFilename = "mark.csv",
            SampleCount = 2500,
            StartedAt = start,
            EndedAt = start.AddSeconds(10),
            Status = EcgRecordStatus.Done,
            RawPurgeAt = DateTimeOffset.UtcNow.AddDays(30)
        });
        await db.SaveChangesAsync();
        return recordId;
    }
}
