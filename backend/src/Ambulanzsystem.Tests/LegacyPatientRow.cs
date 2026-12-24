using Ambulanzsystem.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace Ambulanzsystem.Tests;

internal static class LegacyPatientRow
{
    // Raw insert: upgrade tests run on an older schema, while the current EF model has later patient columns.
    public static async Task<int> InsertAsync(AppDbContext db, int sceneId, string? name = null, Guid? clientGeneratedId = null) =>
        (await db.Database.SqlQuery<int>(
            $"INSERT INTO patients (operation_scene_id, name, client_generated_id, created_at, updated_at) VALUES ({sceneId}, {name}, {clientGeneratedId}, now(), now()) RETURNING id AS \"Value\"")
            .ToListAsync()).Single();
}
