using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Ambulanzsystem.Tests;

public class PatientWriteReceiptMigrationTests
{
    [Fact]
    public async Task Upgrade_PreservesLegacyPatientAndLedger_WithoutInventingCreationReceipt()
    {
        var name = $"receipt_migration_{Guid.NewGuid():N}";
        var cs = new NpgsqlConnectionStringBuilder(TestDatabaseIsolation.MaintenanceConnectionString) { Database = name }.ConnectionString;
        await using var connection = new NpgsqlConnection(TestDatabaseIsolation.MaintenanceConnectionString);
        await connection.OpenAsync();
        await using (var create = connection.CreateCommand()) { create.CommandText = $"CREATE DATABASE \"{name}\""; await create.ExecuteNonQueryAsync(); }
        try
        {
            await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(cs).UseSnakeCaseNamingConvention().Options);
            var migrator = db.GetInfrastructure().GetRequiredService<IMigrator>();
            await migrator.MigrateAsync("20261110142334_AddBodyPartWriteDecision");
            var scene = new OperationScene { Name = "migration" };
            db.OperationScenes.Add(scene); await db.SaveChangesAsync();
            var patientId = await LegacyPatientRow.InsertAsync(db, scene.Id, "legacy", Guid.NewGuid());
            db.Bodies.Add(new Body { PatientId = patientId, BodyPartsJson = BodyRegions.DefaultBodyPartsJson(), RegionTimestampsJson = "{}" });
            var key = Guid.NewGuid();
            db.BodyPartProcessedWrites.Add(new BodyPartProcessedWrite { PatientId = patientId, WriteId = key, Checksum = new string('A', 64), RejectedAsStale = true });
            await db.SaveChangesAsync();
            // Raw reads: the target schema still lacks later patient columns.
            async Task<T> Stored<T>(FormattableString sql) => (await db.Database.SqlQuery<T>(sql).ToListAsync()).Single();
            var createdAt = await Stored<DateTime>($"SELECT created_at AS \"Value\" FROM patients");
            await migrator.MigrateAsync("20261111132316_AddPatientWriteReceipts");
            db.ChangeTracker.Clear();
            Assert.Empty(await db.PatientWriteReceipts.ToListAsync());
            Assert.Equal("legacy", await Stored<string>($"SELECT name AS \"Value\" FROM patients"));
            Assert.Equal(createdAt, await Stored<DateTime>($"SELECT created_at AS \"Value\" FROM patients"));
            Assert.True((await db.BodyPartProcessedWrites.FindAsync(patientId, key))!.RejectedAsStale);
            Assert.Equal("{}", (await db.Bodies.SingleAsync()).RegionTimestampsJson);
        }
        finally
        {
            NpgsqlConnection.ClearPool(new NpgsqlConnection(cs));
            await using var drop = connection.CreateCommand(); drop.CommandText = $"DROP DATABASE \"{name}\" WITH (FORCE)"; await drop.ExecuteNonQueryAsync();
        }
    }
}
