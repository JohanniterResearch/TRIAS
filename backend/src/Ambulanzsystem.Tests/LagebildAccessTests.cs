using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using Ambulanzsystem.Api.Auth;
using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Ambulanzsystem.Tests;

// T-17: the Lagebild (scene patient list, teams, realtime hub) is open to QR sessions only when
// their login code is marked "Leitstelle". Every other QR session keeps intake, triage and
// protocol access but is refused the Lagebild by the server, not just hidden in the UI.
public class LagebildAccessTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private record TokenBearing(string? token);
    private record SceneBearing(int id);
    private record PatientBearing(int id);
    private record TeamBearing(int id);
    private record LoginQrCodeBearing(int id, string qrToken, bool isLeitstelle);

    // Login endpoints share a 10-req/60s rate limit; cache the admin token per factory.
    private static readonly ConcurrentDictionary<WebApplicationFactory<Program>, Task<string>> AdminTokens = new();

    private async Task<HttpClient> AdminClientAsync()
    {
        var token = await AdminTokens.GetOrAdd(factory, f =>
            TestAuth.LoginAsync(f.CreateClient(), "/api/admin-login", "admin", "dev-admin-password"));
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
        return client;
    }

    private static async Task<int> CreateSceneAsync(HttpClient admin)
    {
        var res = await admin.PostAsJsonAsync("/api/operation-scenes", new { name = $"lagebild-{Guid.NewGuid():N}" });
        res.EnsureSuccessStatusCode();
        return (await res.Content.ReadFromJsonAsync<SceneBearing>())!.id;
    }

    private static async Task<LoginQrCodeBearing> GenerateCodeAsync(HttpClient admin, int sceneId, bool? isLeitstelle)
    {
        var res = isLeitstelle is null
            ? await admin.PostAsJsonAsync("/api/login-qr-codes/generate", new { number = 1, eventSceneId = sceneId })
            : await admin.PostAsJsonAsync("/api/login-qr-codes/generate", new { number = 1, eventSceneId = sceneId, isLeitstelle });
        Assert.Equal(HttpStatusCode.Created, res.StatusCode);
        return (await res.Content.ReadFromJsonAsync<LoginQrCodeBearing[]>())!.Single();
    }

    private async Task<(HttpClient Client, string Token)> QrClientAsync(LoginQrCodeBearing code)
    {
        var client = factory.CreateClient();
        var login = await client.PostAsJsonAsync("/api/qr-login", new { qr_code = code.qrToken });
        login.EnsureSuccessStatusCode();
        var token = (await login.Content.ReadFromJsonAsync<TokenBearing>())!.token!;
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
        return (client, token);
    }

    private HubConnection BuildHubConnection(string token) => new HubConnectionBuilder()
        .WithUrl(new Uri(factory.Server.BaseAddress, "/hubs/scene"), options =>
        {
            options.Transports = HttpTransportType.WebSockets;
            options.SkipNegotiation = true;
            options.AccessTokenProvider = () => Task.FromResult<string?>(token);
            options.WebSocketFactory = async (context, cancellationToken) =>
            {
                var client = factory.Server.CreateWebSocketClient();
                client.ConfigureRequest = request => request.Headers.Authorization = $"Bearer {token}";
                return await client.ConnectAsync(context.Uri, cancellationToken);
            };
        }).Build();

    [Fact]
    public async Task GenerateAndList_PersistLeitstelleFlag_DefaultFalse()
    {
        var admin = await AdminClientAsync();
        var scene = await CreateSceneAsync(admin);

        var marked = await GenerateCodeAsync(admin, scene, isLeitstelle: true);
        var unmarked = await GenerateCodeAsync(admin, scene, isLeitstelle: null);
        Assert.True(marked.isLeitstelle);
        Assert.False(unmarked.isLeitstelle);

        var list = await admin.GetFromJsonAsync<LoginQrCodeBearing[]>($"/api/login-qr-codes?eventSceneId={scene}");
        Assert.True(list!.Single(c => c.id == marked.id).isLeitstelle);
        Assert.False(list!.Single(c => c.id == unmarked.id).isLeitstelle);
    }

    [Fact]
    public async Task OrdinaryQrSession_IsRefusedLagebild_ButKeepsIntakeAndTriage()
    {
        var admin = await AdminClientAsync();
        var scene = await CreateSceneAsync(admin);
        var team = (await (await admin.PostAsJsonAsync("/api/teams", new { operationSceneId = scene, name = "Team" }))
            .Content.ReadFromJsonAsync<TeamBearing>())!;
        var (qr, _) = await QrClientAsync(await GenerateCodeAsync(admin, scene, isLeitstelle: false));

        Assert.Equal(HttpStatusCode.Forbidden, (await qr.GetAsync($"/api/persons?operationSceneId={scene}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await qr.GetAsync($"/api/teams?operationSceneId={scene}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await qr.PutAsJsonAsync($"/api/teams/{team.id}", new { status = "busy" })).StatusCode);

        // Intake and triage are unaffected.
        var intake = await qr.PostAsJsonAsync("/api/persons/manual", new { operationSceneId = scene });
        Assert.True(intake.IsSuccessStatusCode, $"intake returned {intake.StatusCode}");
        var patient = (await intake.Content.ReadFromJsonAsync<PatientBearing>())!;
        var triage = await qr.PostAsJsonAsync($"/api/persons/{patient.id}/update-triage-color", new { triageColor = "rot" });
        Assert.Equal(HttpStatusCode.OK, triage.StatusCode);
    }

    [Fact]
    public async Task LeitstelleQrSession_SeesLagebild_ButNoAdministration()
    {
        var admin = await AdminClientAsync();
        var scene = await CreateSceneAsync(admin);
        var team = (await (await admin.PostAsJsonAsync("/api/teams", new { operationSceneId = scene, name = "Team" }))
            .Content.ReadFromJsonAsync<TeamBearing>())!;
        var (qr, _) = await QrClientAsync(await GenerateCodeAsync(admin, scene, isLeitstelle: true));

        Assert.Equal(HttpStatusCode.OK, (await qr.GetAsync($"/api/persons?operationSceneId={scene}")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await qr.GetAsync($"/api/teams?operationSceneId={scene}")).StatusCode);
        Assert.Equal(HttpStatusCode.OK,
            (await qr.PutAsJsonAsync($"/api/teams/{team.id}", new { status = "busy" })).StatusCode);

        // The flag widens a QR session by the Lagebild only — no Leitstelle/Admin functions.
        Assert.Equal(HttpStatusCode.Forbidden, (await qr.GetAsync($"/api/login-qr-codes?eventSceneId={scene}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await qr.PostAsJsonAsync("/api/teams", new { operationSceneId = scene, name = "Neu" })).StatusCode);
    }

    [Fact]
    public async Task Hub_AcceptsLeitstelleQr_RejectsOrdinaryQr()
    {
        var admin = await AdminClientAsync();
        var scene = await CreateSceneAsync(admin);
        var (_, leitstelleToken) = await QrClientAsync(await GenerateCodeAsync(admin, scene, isLeitstelle: true));
        var (_, ordinaryToken) = await QrClientAsync(await GenerateCodeAsync(admin, scene, isLeitstelle: false));

        await using var allowed = BuildHubConnection(leitstelleToken);
        await allowed.StartAsync();
        await allowed.InvokeAsync("JoinScene", scene);

        await using var denied = BuildHubConnection(ordinaryToken);
        await Assert.ThrowsAnyAsync<Exception>(() => denied.StartAsync());
        Assert.NotEqual(HubConnectionState.Connected, denied.State);
    }

    [Fact]
    public async Task QrToken_WhoseLeitstelleClaimDisagreesWithTheCode_IsRejected()
    {
        int sceneId;
        string forgedToken;
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var scene = new OperationScene { Name = $"lagebild-claim-{Guid.NewGuid():N}", Active = true };
            db.Add(scene);
            await db.SaveChangesAsync();
            var code = new QrCodeLogin
            {
                QrToken = Guid.NewGuid().ToString(), EventSceneId = scene.Id,
                FirstLogin = DateTime.UtcNow, ExpiresAt = DateTime.UtcNow.AddHours(1), IsLeitstelle = false,
            };
            db.Add(code);
            await db.SaveChangesAsync();
            sceneId = scene.Id;
            // Server-signed, but claims Leitstelle for a code that is not marked: must not pass.
            forgedToken = scope.ServiceProvider.GetRequiredService<TokenService>()
                .IssueQrToken(code.Id, scene.Id, code.ExpiresAt!.Value, leitstelle: true).Token;
        }

        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", forgedToken);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync($"/api/persons?operationSceneId={sceneId}")).StatusCode);
    }
}
