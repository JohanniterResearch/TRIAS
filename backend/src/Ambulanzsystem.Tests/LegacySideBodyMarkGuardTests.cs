using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Ambulanzsystem.Tests;

// The 59-region catalog draws 16 old front-view left/right keys on the other side of the figure.
// The upgrade has no safe way to reinterpret such a mark, so it must stop instead.
public class LegacySideBodyMarkGuardTests
{
    private const string LastBeforeGuard = "20261128133328_AddLoginQrLeitstelleFlag";

    // "bauch_vorne" is a retired key: only cards written with the old catalog carry it.
    [Theory]
    [InlineData("{\"bauch_vorne\":0,\"knie_links_vorne\":1}", true)]
    [InlineData("{\"bauch_vorne\":0,\"hand_rechts_vorne\":1}", true)]
    [InlineData("{\"bauch_vorne\":1,\"knie_links_vorne\":0,\"knie_links_hinten\":1,\"kopf_vorne\":1}", false)]
    [InlineData("{\"knie_links_vorne\":1,\"hand_rechts_vorne\":1,\"brustwirbel\":0}", false)]
    public async Task Upgrade_StopsOnlyForSideMarksOnOldCatalogCards(string bodyParts, bool stops)
    {
        var name = $"side_guard_{Guid.NewGuid():N}";
        var cs = new NpgsqlConnectionStringBuilder(TestDatabaseIsolation.MaintenanceConnectionString) { Database = name }.ConnectionString;
        await using var connection = new NpgsqlConnection(TestDatabaseIsolation.MaintenanceConnectionString);
        await connection.OpenAsync();
        await using (var create = connection.CreateCommand()) { create.CommandText = $"CREATE DATABASE \"{name}\""; await create.ExecuteNonQueryAsync(); }
        try
        {
            await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(cs).UseSnakeCaseNamingConvention().Options);
            var migrator = db.GetInfrastructure().GetRequiredService<IMigrator>();
            await migrator.MigrateAsync(LastBeforeGuard);
            var patient = new Patient { Name = "guard", OperationScene = new OperationScene { Name = "migration" } };
            db.Patients.Add(patient); await db.SaveChangesAsync();
            db.Bodies.Add(new Body { PatientId = patient.Id, BodyPartsJson = bodyParts, RegionTimestampsJson = "{}" });
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var stored = (await db.Bodies.AsNoTracking().SingleAsync()).BodyPartsJson;

            var error = await Record.ExceptionAsync(() => migrator.MigrateAsync());

            if (stops)
            {
                Assert.Contains("1 body map(s)", Assert.IsType<PostgresException>(error).MessageText);
                Assert.NotEmpty(await db.Database.GetPendingMigrationsAsync());
            }
            else
            {
                Assert.Null(error);
                Assert.Empty(await db.Database.GetPendingMigrationsAsync());
            }
            Assert.Equal(stored, (await db.Bodies.AsNoTracking().SingleAsync()).BodyPartsJson);
        }
        finally
        {
            NpgsqlConnection.ClearPool(new NpgsqlConnection(cs));
            await using var drop = connection.CreateCommand(); drop.CommandText = $"DROP DATABASE \"{name}\" WITH (FORCE)"; await drop.ExecuteNonQueryAsync();
        }
    }
}
