using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Xunit;
using System.Text.Json;
using Ambulanzsystem.DemoData;

namespace Ambulanzsystem.Tests;

// Runs against the same dev docker-compose Postgres server as the other integration tests, but
// in its own throwaway database (created and dropped per test), separately from the other
// integration tests' process-isolated database. DataSeeder.SeedUsersAsync is guarded on
// "Users table is empty", so every seeder test needs a fresh database.
// EnsureCreatedAsync (not MigrateAsync) is used to stand up the schema: it builds straight from
// the current model, so this test doesn't depend on the migration history table being usable in
// a schema other than the one it was authored against.
public class DataSeederTests : IAsyncLifetime
{
    private static string MaintenanceConnectionString => TestDatabaseIsolation.MaintenanceConnectionString;

    private readonly string _testDbName = $"seedtest_{Guid.NewGuid():N}";

    private sealed class FakeEnv(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "test";
        public string ContentRootPath { get; set; } = ".";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static IConfiguration Config(params (string Key, string Value)[] values) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(values.ToDictionary(v => v.Key, v => (string?)v.Value))
            .Build();

    public async Task InitializeAsync()
    {
        await using var conn = new NpgsqlConnection(MaintenanceConnectionString);
        await conn.OpenAsync();
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = $"CREATE DATABASE \"{_testDbName}\"";
        await cmd.ExecuteNonQueryAsync();
    }

    public async Task DisposeAsync()
    {
        // Drop pooled connections to the test database first — Npgsql pools by connection
        // string, so a leftover idle connection would otherwise make DROP DATABASE fail with
        // "database is being accessed by other users".
        NpgsqlConnection.ClearPool(new NpgsqlConnection(
            new NpgsqlConnectionStringBuilder(MaintenanceConnectionString) { Database = _testDbName }.ConnectionString));

        await using var conn = new NpgsqlConnection(MaintenanceConnectionString);
        await conn.OpenAsync();

        await using (var terminate = conn.CreateCommand())
        {
            terminate.CommandText = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = @name";
            terminate.Parameters.AddWithValue("name", _testDbName);
            await terminate.ExecuteNonQueryAsync();
        }

        await using var drop = conn.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{_testDbName}\"";
        await drop.ExecuteNonQueryAsync();
    }

    private AppDbContext NewDbContext()
    {
        var csb = new NpgsqlConnectionStringBuilder(MaintenanceConnectionString) { Database = _testDbName };
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql(csb.ConnectionString)
            .UseSnakeCaseNamingConvention()
            .Options;
        return new AppDbContext(options);
    }

    [Fact]
    public async Task Production_SeedsOnlyBootstrapAdmin_NoDemoCredentials()
    {
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();

        var config = Config(
            ("Bootstrap:AdminUsername", "admin"),
            ("Bootstrap:AdminPassword", "a-real-production-password"),
            ("BACKUP_EXPECTED_DEPLOYMENT_ID", "test-production-deployment"));

        await DataSeeder.SeedAsync(db, config, new FakeEnv(Environments.Production));

        var users = await db.Users.ToListAsync();
        var user = Assert.Single(users);
        Assert.Equal("admin", user.Username);
        Assert.Equal(Role.Admin, user.Role);
        Assert.True(user.RequiresPasswordChange);
        Assert.DoesNotContain(users, u => u.Username == "responder-demo");
    }

    [Fact]
    public async Task Production_WithDemoSeedingFlagSet_StillDoesNotSeedDemoUser()
    {
        // The demo-seeding flag alone must never be enough in Production — it's gated on
        // Development too (DataSeeder.SeedUsersAsync).
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();

        var config = Config(
            ("Bootstrap:AdminPassword", "a-real-production-password"),
            ("Bootstrap:SeedDevSampleData", "true"),
            ("BACKUP_EXPECTED_DEPLOYMENT_ID", "test-production-deployment"));

        await DataSeeder.SeedAsync(db, config, new FakeEnv(Environments.Production));

        var users = await db.Users.ToListAsync();
        Assert.Single(users);
        Assert.DoesNotContain(users, u => u.Username == "responder-demo");
    }

    [Fact]
    public async Task Development_WithDemoSeedingEnabled_SeedsDemoResponderAccount()
    {
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();

        var config = Config(
            ("Bootstrap:AdminPassword", "dev-admin-password"),
            ("Bootstrap:SeedDevSampleData", "true"));

        await DataSeeder.SeedAsync(db, config, new FakeEnv(Environments.Development));

        var users = await db.Users.ToListAsync();
        Assert.Equal(2, users.Count);
        var demo = users.Single(u => u.Username == "responder-demo");
        Assert.Equal(Role.Responder, demo.Role);
        Assert.False(demo.RequiresPasswordChange);
        var bodies = await db.Bodies.ToListAsync();
        Assert.Equal(4, bodies.Count);
        foreach (var body in bodies)
        {
            var parts = JsonSerializer.Deserialize<Dictionary<string, int>>(body.BodyPartsJson)!;
            Assert.Equal(59, parts.Count);
            Assert.Equal(BodyRegions.AllKeys.Order(), parts.Keys.Order());
        }
    }

    [Fact]
    public async Task Development_WithoutDemoSeedingFlag_DoesNotSeedDemoUser()
    {
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();

        var config = Config(("Bootstrap:AdminPassword", "dev-admin-password"));

        await DataSeeder.SeedAsync(db, config, new FakeEnv(Environments.Development));

        var users = await db.Users.ToListAsync();
        Assert.Single(users);
        var deploymentId = await db.Database.SqlQuery<string>(
            $"SELECT value AS \"Value\" FROM operational_metadata WHERE key = 'deployment_id'").SingleAsync();
        Assert.Equal("development", deploymentId);
    }

    [Fact]
    public async Task ReviewedDemoUpgrade_PreservesValuesTimesAndOtherPatients_AndIsRepeatable()
    {
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();
        await DataSeeder.SeedAsync(db, Config(("Bootstrap:SeedDevSampleData", "true")), new FakeEnv(Environments.Development));
        var bodies = await db.Bodies.OrderBy(b => b.Id).ToListAsync();
        foreach (var body in bodies) body.BodyPartsJson = "{\"kopf_vorne\":1,\"bauch_vorne\":0}";
        // A later/manual patient in the same scene is not evidence of seed provenance.
        var other = new Patient { OperationSceneId = (await db.OperationScenes.SingleAsync()).Id,
            HumanReadableId = "manual-test", Name = "Synthetic non-seed patient" };
        db.Patients.Add(other);
        await db.SaveChangesAsync();
        db.Bodies.Add(new Body { PatientId = other.Id, BodyPartsJson = "{\"bauch_vorne\":1}" });
        db.BodyPartProcessedWrites.Add(new BodyPartProcessedWrite { PatientId = bodies[0].PatientId,
            WriteId = Guid.NewGuid(), Checksum = "unchanged-original-checksum" });
        db.AuditLogs.Add(new AuditLog { ActorRole = "test", Action = "write", EntityType = "body",
            PatientId = bodies[0].PatientId, ChangedFieldsJson = "[\"bauch_vorne\"]" });
        await db.SaveChangesAsync();
        // Simulates the separate PR's optional ledger without changing this branch's model.
        await db.Database.ExecuteSqlRawAsync("ALTER TABLE bodies ADD COLUMN region_timestamps_json jsonb");
        var oldTimes = "{\"kopf_vorne\":\"2026-09-01T00:00:00Z\",\"bauch_vorne\":\"2026-08-01T00:00:00Z\"}";
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE bodies SET region_timestamps_json = {oldTimes}::jsonb");
        var cs = db.Database.GetConnectionString()!;
        // Compare persisted PostgreSQL precision, not the pre-save .NET ticks.
        var firstPatient = bodies[0].PatientId;
        var before = await db.Bodies.AsNoTracking().Where(b => b.PatientId == firstPatient).Select(b => b.UpdatedAt).SingleAsync();
        var plan = await DemoBodyRegionUpgrade.PreviewAsync(cs);
        Assert.Equal(4, plan.Rows.Count);
        Assert.All(plan.Rows, row => Assert.Equal(2, row.Before.Count)); // preview made no writes
        Assert.Equal(4, await DemoBodyRegionUpgrade.ApplyAsync(cs, plan));
        Assert.Equal(0, await DemoBodyRegionUpgrade.ApplyAsync(cs, plan));
        db.ChangeTracker.Clear();
        var updated = await db.Bodies.SingleAsync(b => b.PatientId == bodies[0].PatientId);
        var parts = JsonSerializer.Deserialize<Dictionary<string, int>>(updated.BodyPartsJson)!;
        Assert.Equal(59, parts.Count);
        Assert.Equal(1, parts["kopf_vorne"]);
        Assert.Equal(before, updated.UpdatedAt);
        Assert.Equal("{\"bauch_vorne\": 1}", (await db.Bodies.SingleAsync(b => b.PatientId == other.Id)).BodyPartsJson);
        Assert.Equal("unchanged-original-checksum", (await db.BodyPartProcessedWrites.SingleAsync()).Checksum);
        Assert.Equal("[\"bauch_vorne\"]", (await db.AuditLogs.SingleAsync()).ChangedFieldsJson);
        var times = await db.Database.SqlQuery<string>($"SELECT region_timestamps_json::text AS \"Value\" FROM bodies WHERE id={updated.Id}").SingleAsync();
        var ledger = JsonSerializer.Deserialize<Dictionary<string, string>>(times)!;
        Assert.Single(ledger);
        Assert.Equal("2026-09-01T00:00:00Z", ledger["kopf_vorne"]);
    }

    [Fact]
    public async Task DemoUpgrade_RejectsAmbiguousLegacyMarksAndChangedReviewedData()
    {
        await using var db = NewDbContext();
        await db.Database.EnsureCreatedAsync();
        await DataSeeder.SeedAsync(db, Config(("Bootstrap:SeedDevSampleData", "true")), new FakeEnv(Environments.Development));
        var body = await db.Bodies.FirstAsync();
        body.BodyPartsJson = "{\"bauch_vorne\":1}";
        await db.SaveChangesAsync();
        var cs = db.Database.GetConnectionString()!;
        await Assert.ThrowsAsync<InvalidOperationException>(() => DemoBodyRegionUpgrade.PreviewAsync(cs));
        body.BodyPartsJson = "{\"bauch_vorne\":0}";
        await db.SaveChangesAsync();
        var plan = await DemoBodyRegionUpgrade.PreviewAsync(cs);
        body.BodyPartsJson = "{\"bauch_vorne\":0,\"kopf_vorne\":1}";
        await db.SaveChangesAsync();
        await Assert.ThrowsAsync<InvalidOperationException>(() => DemoBodyRegionUpgrade.ApplyAsync(cs, plan));
        db.ChangeTracker.Clear();
        Assert.Equal(2, JsonSerializer.Deserialize<Dictionary<string, int>>((await db.Bodies.SingleAsync(b => b.Id == body.Id)).BodyPartsJson)!.Count);
    }
}
