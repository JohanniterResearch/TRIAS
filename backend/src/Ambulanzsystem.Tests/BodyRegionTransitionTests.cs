using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Ambulanzsystem.Api.Dtos;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Ambulanzsystem.Tests;

// TestDatabaseIsolation creates a fresh randomly named database before this assembly runs.
public class BodyRegionTransitionTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public void NewCards_ContainExactly59UniquePlsKeys()
    {
        var parts = JsonSerializer.Deserialize<Dictionary<string, int>>(BodyRegions.DefaultBodyPartsJson())!;
        Assert.Equal(59, parts.Count);
        Assert.Equal(59, BodyRegions.AllKeys.Distinct().Count());
        Assert.All(parts.Values, value => Assert.Equal(0, value));
        Assert.Contains("brust_links", parts.Keys);
        Assert.Contains("auge_links", parts.Keys);
        Assert.Contains("brustwirbel", parts.Keys);
        Assert.DoesNotContain("brust_links_vorne", parts.Keys);
    }

    [Fact]
    public async Task ResponderAndSparseAdminWrites_PreserveLegacyAndMissingEntries()
    {
        var (client, id) = await Setup();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var body = await db.Bodies.SingleAsync(b => b.PatientId == id);
            body.BodyPartsJson = "{\"kopf_vorne\":0,\"bauch_vorne\":1,\"gesaess_hinten\":0}";
            await db.SaveChangesAsync();
        }
        var response = await client.PutAsJsonAsync("/api/body-parts", new ToggleBodyPartRequest(id, "hand_links_vorne", true));
        response.EnsureSuccessStatusCode();
        var parts = (await response.Content.ReadFromJsonAsync<BodyPartsResponse>())!.BodyParts;
        Assert.Equal(1, parts["bauch_vorne"]);
        Assert.Equal(0, parts["gesaess_hinten"]);
        Assert.False(parts.ContainsKey("mund"));

        var search = await client.GetFromJsonAsync<JsonElement>($"/api/admin/patients?search={id}");
        var reference = Uri.EscapeDataString(search.GetProperty("items")[0].GetProperty("editReference").GetString()!);
        response = await client.PutAsJsonAsync($"/api/admin/patients/{reference}/body-parts",
            new AdminBodyPartsUpdate(new() { ["kopf_vorne"] = 1 }, "Körperregion korrigiert"));
        response.EnsureSuccessStatusCode();
        parts = (await client.GetFromJsonAsync<BodyPartsResponse>($"/api/body-parts?idpatient={id}"))!.BodyParts;
        Assert.Equal(1, parts["kopf_vorne"]);
        Assert.Equal(1, parts["hand_links_vorne"]);
        Assert.Equal(1, parts["bauch_vorne"]);
        Assert.Equal(0, parts["gesaess_hinten"]);
        Assert.False(parts.ContainsKey("mund"));
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(
            $"/api/admin/patients/{reference}/body-parts",
            new AdminBodyPartsUpdate(new() { ["bauch_vorne"] = 0 }, "Keine Umdeutung"))).StatusCode);
    }

    [Fact]
    public async Task RegularCard_ResponderAndAdminSaveReload_KeepExactly59CanonicalKeys()
    {
        var (client, id) = await Setup();
        var initial = (await client.GetFromJsonAsync<BodyPartsResponse>($"/api/body-parts?idpatient={id}"))!.BodyParts;
        Assert.Equal(59, initial.Count);
        (await client.PutAsJsonAsync("/api/body-parts", new ToggleBodyPartRequest(id, "hand_links_vorne", true))).EnsureSuccessStatusCode();
        var afterResponder = (await client.GetFromJsonAsync<BodyPartsResponse>($"/api/body-parts?idpatient={id}"))!.BodyParts;
        Assert.Equal(1, afterResponder["hand_links_vorne"]);
        var search = await client.GetFromJsonAsync<JsonElement>($"/api/admin/patients?search={id}");
        var reference = Uri.EscapeDataString(search.GetProperty("items")[0].GetProperty("editReference").GetString()!);
        (await client.PutAsJsonAsync($"/api/admin/patients/{reference}/body-parts",
            new AdminBodyPartsUpdate(new() { ["ruecken_rechts"] = 1 }, "Synthetischer Testzustand"))).EnsureSuccessStatusCode();
        var details = await client.GetFromJsonAsync<JsonElement>($"/api/admin/patients/{reference}/details");
        var afterAdmin = details.GetProperty("bodyParts").Deserialize<Dictionary<string, int>>()!;
        Assert.Equal(59, afterAdmin.Count);
        Assert.Equal(BodyRegions.AllKeys.Order(), afterAdmin.Keys.Order());
        Assert.Equal(1, afterAdmin["hand_links_vorne"]);
        Assert.Equal(1, afterAdmin["ruecken_rechts"]);
    }

    [Fact]
    public async Task ProcessedLegacyRetry_IsRecognizedVerbatim_ButNewLegacyOrdersAreBlocked()
    {
        var (client, id) = await Setup();
        var key = Guid.NewGuid();
        var original = new ToggleBodyPartRequest(id, "bauch_vorne", true);
        var checksum = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(original)));
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var body = await db.Bodies.SingleAsync(b => b.PatientId == id);
            body.BodyPartsJson = "{\"bauch_vorne\":1}";
            db.BodyPartProcessedWrites.Add(new BodyPartProcessedWrite { PatientId = id, WriteId = key, Checksum = checksum });
            await db.SaveChangesAsync();
        }
        var request = new HttpRequestMessage(HttpMethod.Put, "/api/body-parts") { Content = JsonContent.Create(original) };
        request.Headers.Add("Idempotency-Key", key.ToString());
        (await client.SendAsync(request)).EnsureSuccessStatusCode();
        request = new(HttpMethod.Put, "/api/body-parts") { Content = JsonContent.Create(original with { IsClicked = false }) };
        request.Headers.Add("Idempotency-Key", key.ToString());
        Assert.Equal(HttpStatusCode.Conflict, (await client.SendAsync(request)).StatusCode);
        request = new(HttpMethod.Put, "/api/body-parts") { Content = JsonContent.Create(original) };
        request.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString());
        Assert.Equal(HttpStatusCode.BadRequest, (await client.SendAsync(request)).StatusCode);
        using var checkScope = factory.Services.CreateScope();
        var checkDb = checkScope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal(checksum, (await checkDb.BodyPartProcessedWrites.SingleAsync(w => w.PatientId == id)).Checksum);
        Assert.Equal(1, await checkDb.BodyPartProcessedWrites.CountAsync(w => w.PatientId == id));
        Assert.Equal(1, JsonSerializer.Deserialize<Dictionary<string, int>>((await checkDb.Bodies.SingleAsync(b => b.PatientId == id)).BodyPartsJson)!["bauch_vorne"]);
        Assert.False(await checkDb.AuditLogs.AnyAsync(a => a.PatientId == id && a.EntityType == "body" && a.Action == "write"));
    }

    private async Task<(HttpClient Client, int Id)> Setup()
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", await TestAuth.LoginAsync(client,
            "/api/admin-login", "admin", "dev-admin-password"));
        var scene = await (await client.PostAsJsonAsync("/api/operation-scenes", new { name = $"regions-{Guid.NewGuid():N}" }))
            .Content.ReadFromJsonAsync<JsonElement>();
        var response = await client.PostAsJsonAsync("/api/persons/manual", new { operationSceneId = scene.GetProperty("id").GetInt32() });
        response.EnsureSuccessStatusCode();
        return (client, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32());
    }
}
