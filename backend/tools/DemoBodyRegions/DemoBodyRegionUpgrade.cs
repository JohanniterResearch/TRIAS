using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Ambulanzsystem.Api.Data;
using Npgsql;

namespace Ambulanzsystem.DemoData;

public sealed record DemoRegionRow(int PatientId, int BodyId, string PatientSnapshot, string SceneSnapshot,
    string BodySnapshot, Dictionary<string, int> Before, Dictionary<string, int> After,
    string[] RemovedKeys, string? BeforeTimes, string? AfterTimes);
public sealed record DemoRegionPlan(string Policy, string Host, int Port, string Database,
    string CatalogHash, List<DemoRegionRow> Rows);

// Explicit local maintenance command, never run during API startup. No schema migration.
public static class DemoBodyRegionUpgrade
{
    public const string Policy = "synthetic-seeded-demo-59-v1";
    private static string CatalogHash => Convert.ToHexString(SHA256.HashData(
        JsonSerializer.SerializeToUtf8Bytes(BodyRegions.AllKeys.OrderBy(k => k, StringComparer.Ordinal))));

    public static async Task<DemoRegionPlan> PreviewAsync(string connectionString)
    {
        var target = LocalTarget(connectionString);
        await using var db = new NpgsqlConnection(connectionString);
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        await Execute(db, "SET TRANSACTION READ ONLY");
        await RequireDevelopment(db);
        var rows = await SeedRows(db, false);
        await tx.CommitAsync();
        return new(Policy, target.Host!, target.Port, target.Database!, CatalogHash, rows);
    }

    public static async Task<int> ApplyAsync(string connectionString, DemoRegionPlan plan)
    {
        var target = LocalTarget(connectionString);
        if (plan.Policy != Policy || plan.Host != target.Host || plan.Port != target.Port ||
            plan.Database != target.Database || plan.CatalogHash != CatalogHash)
            throw new InvalidOperationException("Plan target, policy or catalog differs. Generate a new preview.");
        await using var db = new NpgsqlConnection(connectionString);
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable);
        await RequireDevelopment(db);
        var current = await SeedRows(db, true);
        if (!plan.Rows.Select(r => r.PatientId).Order().SequenceEqual(current.Select(r => r.PatientId).Order()))
            throw new InvalidOperationException("Seed identities changed since preview. No writes performed.");
        var changed = 0;
        foreach (var before in plan.Rows)
        {
            var row = current.Single(r => r.PatientId == before.PatientId);
            if (row.BodyId != before.BodyId || row.PatientSnapshot != before.PatientSnapshot || row.SceneSnapshot != before.SceneSnapshot)
                throw new InvalidOperationException("Patient/scene changed since preview. No writes committed.");
            if (!SameParts(before.After, row.After) || !SameJson(before.AfterTimes, row.AfterTimes))
                throw new InvalidOperationException("Plan contents or current values differ. Generate a new preview.");
            // Same reviewed plan is repeatable without touching timestamps, audit or receipts.
            if (SameParts(row.Before, before.After) && SameJson(row.BeforeTimes, before.AfterTimes)) continue;
            if (row.BodySnapshot != before.BodySnapshot)
                throw new InvalidOperationException("Body changed since preview. No writes committed.");
            var sql = "UPDATE bodies SET body_parts = @parts::jsonb" +
                (row.BeforeTimes is null ? "" : ", region_timestamps_json = @times::jsonb") + " WHERE id = @id AND patient_id = @patient";
            await using var command = new NpgsqlCommand(sql, db);
            command.Parameters.AddWithValue("parts", JsonSerializer.Serialize(before.After));
            if (row.BeforeTimes is not null) command.Parameters.AddWithValue("times", before.AfterTimes!);
            command.Parameters.AddWithValue("id", row.BodyId);
            command.Parameters.AddWithValue("patient", row.PatientId);
            if (await command.ExecuteNonQueryAsync() != 1) throw new InvalidOperationException("Unexpected update count.");
            changed++;
        }
        await tx.CommitAsync();
        return changed;
    }

    private static NpgsqlConnectionStringBuilder LocalTarget(string connectionString)
    {
        var target = new NpgsqlConnectionStringBuilder(connectionString);
        if (target.Host is not ("localhost" or "127.0.0.1" or "::1") || string.IsNullOrEmpty(target.Database))
            throw new InvalidOperationException("Only explicit local database targets are permitted.");
        return target;
    }

    private static async Task RequireDevelopment(NpgsqlConnection db)
    {
        await using var command = new NpgsqlCommand("SELECT value FROM operational_metadata WHERE key='deployment_id'", db);
        if (await command.ExecuteScalarAsync() as string != "development")
            throw new InvalidOperationException("Only a database with deployment_id=development is eligible.");
    }

    private static async Task<List<DemoRegionRow>> SeedRows(NpgsqlConnection db, bool lockRows)
    {
        // Full snapshots guard against concurrent edits. Provenance requires the exact seed scene,
        // color/GPS tuple and birth-time relationship, not an empty patient name or scene alone.
        var sql = """
            SELECT p.id,b.id,to_jsonb(p)::text,to_jsonb(s)::text,to_jsonb(b)::text
            FROM patients p JOIN operation_scenes s ON s.id=p.operation_scene_id
            JOIN bodies b ON b.patient_id=p.id
            WHERE s.name=@name AND s.description=@description
              AND p.user_id_user IS NULL AND p.client_generated_id IS NULL
              AND p.human_readable_id IS NULL AND p.location_source='gps'
              AND p.created_at >= s.created_at AND p.created_at <= s.created_at + interval '10 seconds'
              AND b.created_at >= p.created_at AND b.created_at <= p.created_at + interval '10 seconds'
            ORDER BY p.id
            """ + (lockRows ? " FOR UPDATE OF p,b,s" : "");
        await using var command = new NpgsqlCommand(sql, db);
        command.Parameters.AddWithValue("name", DevelopmentSamples.SceneName);
        command.Parameters.AddWithValue("description", DevelopmentSamples.SceneDescription);
        var result = new List<DemoRegionRow>();
        var tuples = new HashSet<string>();
        var scenes = new HashSet<int>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            var patient = reader.GetString(2);
            var scene = reader.GetString(3);
            var body = reader.GetString(4);
            using var p = JsonDocument.Parse(patient);
            var value = p.RootElement;
            var sample = DevelopmentSamples.Patients.SingleOrDefault(seed =>
                value.GetProperty("triagefarbe").GetString() == seed.Color &&
                value.GetProperty("latitude_patient").ValueKind == JsonValueKind.Number &&
                value.GetProperty("longitude_patient").ValueKind == JsonValueKind.Number &&
                value.GetProperty("latitude_patient").GetDouble() == seed.Latitude &&
                value.GetProperty("longitude_patient").GetDouble() == seed.Longitude);
            if (sample.Color is null) continue;
            if (!tuples.Add(sample.Color)) throw new InvalidOperationException("Duplicate seed signature: manual identification required.");
            scenes.Add(value.GetProperty("operation_scene_id").GetInt32());
            using var b = JsonDocument.Parse(body);
            var parts = b.RootElement.GetProperty("body_parts").Deserialize<Dictionary<string, int>>()!;
            var removed = parts.Keys.Except(BodyRegions.AllKeys).OrderBy(k => k, StringComparer.Ordinal).ToArray();
            if (removed.Any(key => parts[key] != 0))
                throw new InvalidOperationException($"Patient {reader.GetInt32(0)} has ambiguous legacy marks: explicit new synthetic fixture required. No writes performed.");
            if (parts.Values.Any(v => v is not (0 or 1))) throw new InvalidOperationException("Unexpected stored region value.");
            var after = BodyRegions.AllKeys.ToDictionary(k => k, k => parts.GetValueOrDefault(k));
            var times = b.RootElement.TryGetProperty("region_timestamps_json", out var t) ? t.GetRawText() : null;
            string? afterTimes = null;
            if (times is not null)
            {
                var ledger = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(times)!;
                afterTimes = JsonSerializer.Serialize(ledger.Where(kv => after.ContainsKey(kv.Key)).ToDictionary(kv => kv.Key, kv => kv.Value));
            }
            result.Add(new(reader.GetInt32(0), reader.GetInt32(1), patient, scene, body, parts, after, removed, times, afterTimes));
        }
        if (result.Count != 4 || scenes.Count != 1)
            throw new InvalidOperationException("Complete unique four-patient development seed not proven. Manual identification required; no writes performed.");
        return result;
    }

    private static bool SameParts(Dictionary<string, int> a, Dictionary<string, int> b) =>
        a.Count == b.Count && a.All(kv => b.TryGetValue(kv.Key, out var value) && value == kv.Value);
    private static bool SameJson(string? a, string? b) => a is null || b is null ? a == b :
        JsonSerializer.Serialize(JsonSerializer.Deserialize<SortedDictionary<string, JsonElement>>(a)) ==
        JsonSerializer.Serialize(JsonSerializer.Deserialize<SortedDictionary<string, JsonElement>>(b));
    private static async Task Execute(NpgsqlConnection db, string sql)
    {
        await using var command = new NpgsqlCommand(sql, db);
        await command.ExecuteNonQueryAsync();
    }
}
