using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using SaEkg.Domain.Entities;
using SaEkg.Domain.Enums;
using SaEkg.Infrastructure.Persistence;

namespace SaEkg.Api;

public static class DevSeed
{
    public static async Task EnsureAsync(SaEkgDbContext db, PasswordHasher<User> hasher)
    {
        var now = DateTimeOffset.UtcNow;
        var admin = await EnsureUserAsync(db, hasher, "admin@saekg.local", "AdminPass1", UserRole.Admin, now);
        var doctor = await EnsureUserAsync(db, hasher, "doctor@saekg.local", "DoctorPass1", UserRole.Doctor, now);
        var patient = await EnsureUserAsync(db, hasher, "patient@saekg.local", "Password1", UserRole.Patient, now);

        if (!await db.Doctors.AnyAsync(x => x.UserId == doctor.Id))
        {
            db.Doctors.Add(new Doctor { UserId = doctor.Id });
        }

        var patientRow = await db.Patients.FirstOrDefaultAsync(x => x.UserId == patient.Id);
        if (patientRow is null)
        {
            db.Patients.Add(new Patient
            {
                UserId = patient.Id,
                ConsentSigned = true,
                ConsentSignedAt = now
            });
        }
        else if (!patientRow.ConsentSigned)
        {
            patientRow.ConsentSigned = true;
            patientRow.ConsentSignedAt ??= now;
        }

        if (!await db.MedicalCards.AnyAsync(x => x.PatientId == patient.Id))
        {
            db.MedicalCards.Add(new MedicalCard
            {
                Id = Guid.NewGuid(),
                PatientId = patient.Id,
                LastName = "Иванов",
                FirstName = "Иван",
                MiddleName = "Иванович",
                BirthDate = new DateOnly(1990, 3, 15),
                Sex = Sex.Male
            });
        }

        if (!await db.DoctorPatients.AnyAsync(x => x.DoctorId == doctor.Id && x.PatientId == patient.Id))
        {
            db.DoctorPatients.Add(new DoctorPatient
            {
                DoctorId = doctor.Id,
                PatientId = patient.Id,
                AssignedAt = now,
                AssignedBy = admin.Id
            });
        }

        if (!await db.Devices.AnyAsync(x => x.SerialNumber == "SN-100"))
        {
            db.Devices.Add(new Device
            {
                Id = Guid.NewGuid(),
                Name = "Holter A",
                SerialNumber = "SN-100",
                Model = "M1"
            });
        }

        await db.SaveChangesAsync();
    }

    private static async Task<User> EnsureUserAsync(
        SaEkgDbContext db,
        PasswordHasher<User> hasher,
        string email,
        string password,
        string role,
        DateTimeOffset now)
    {
        var existing = await db.Users.FirstOrDefaultAsync(x => x.Email == email);
        if (existing is not null)
        {
            return existing;
        }

        var user = new User
        {
            Id = Guid.NewGuid(),
            Email = email,
            Role = role,
            CreatedAt = now,
            UpdatedAt = now
        };
        user.PasswordHash = hasher.HashPassword(user, password);
        db.Users.Add(user);
        return user;
    }
}
