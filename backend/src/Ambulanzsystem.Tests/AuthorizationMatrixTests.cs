using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using Ambulanzsystem.Api.Auth;
using Ambulanzsystem.Api.Data;
using Ambulanzsystem.Api.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Ambulanzsystem.Tests;

// T-10: one place that states, for every endpoint of the API and the realtime hub, which login
// type may use it. The matrix is evaluated against the real endpoint metadata and the real
// authorization policies, so
//   - a new endpoint fails this test until someone decides who may call it, and
//   - a changed [Authorize] attribute or policy fails it until the table is updated on purpose.
// It covers the policy layer only. Scene scoping, ownership and session liveness are checked
// inside the actions/validator and have their own HTTP tests (SceneAccessRestTests,
// SessionSecurityGapTests, ApiTrustBoundaryTests and the QR tests below).
public class AuthorizationMatrixTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    // A = admin, L = leitstelle, U = user (responder), Q = ordinary QR, QL = QR marked Leitstelle,
    // "-" = public (no login needed).
    private const string Public = "-";
    private const string AdminOnly = "A";
    private const string LeitstelleOrAdmin = "A L";
    private const string HumanAccounts = "A L U";
    private const string Lagebild = "A L U QL";
    private const string Triage = "A L U Q QL";

    private static readonly Dictionary<string, string> Expected = new()
    {
        // Login / session
        ["POST api/qr-login"] = Public,
        ["POST api/user-login"] = Public,
        ["POST api/admin-login"] = Public,
        ["POST api/refresh-token"] = Public,
        ["POST api/dev-login"] = Public,
        ["POST api/logout"] = HumanAccounts,
        ["POST api/validate-token"] = Triage,
        ["POST api/users/change-password"] = HumanAccounts,
        ["POST api/users/self-cancel"] = Triage,
        ["GET health"] = Public,

        // Triage functions: the only things an ordinary QR session may do
        ["GET api/operation-scenes"] = Triage,
        ["POST api/verify-patient-qr-code"] = Triage,
        ["POST api/persons/manual"] = Triage,
        ["POST api/persons/{id:int}/reassign-qr-code"] = Triage,
        ["POST api/persons/{id:int}/update-triage-color"] = Triage,
        ["POST api/persons/{id:int}/respiration"] = Triage,
        ["POST api/persons/{id:int}/location"] = Triage,
        ["GET api/body-parts"] = Triage,
        ["PUT api/body-parts"] = Triage,
        ["GET api/persons/{patientId:int}/ambulanzprotokoll-page1"] = Triage,
        ["PUT api/persons/{patientId:int}/ambulanzprotokoll-page1"] = Triage,

        // Lagebild (T-17)
        ["GET api/persons"] = Lagebild,
        ["GET api/teams"] = Lagebild,
        ["PUT api/teams/{id:int}"] = Lagebild,
        ["* hubs/scene"] = Lagebild,
        ["* hubs/scene/negotiate"] = Lagebild,

        // Human accounts only (owner/scene rules inside the action)
        ["GET api/persons/{patientId:int}/ambulanzprotokoll-page1/export"] = HumanAccounts,

        // Leitstelle and admin
        ["POST api/teams"] = LeitstelleOrAdmin,
        ["POST api/operation-scenes"] = LeitstelleOrAdmin,
        ["GET api/persons/{id:int}/triage-history"] = LeitstelleOrAdmin,
        ["POST api/login-qr-codes/generate"] = LeitstelleOrAdmin,
        ["GET api/login-qr-codes"] = LeitstelleOrAdmin,
        ["POST api/login-qr-codes/{id:int}/revoke"] = LeitstelleOrAdmin,
        ["GET api/patient-qr-codes/unused"] = LeitstelleOrAdmin,
        ["POST api/users/{id:int}/revoke"] = LeitstelleOrAdmin,

        // Admin only
        ["DELETE api/operation-scenes/{id:int}"] = AdminOnly,
        ["POST api/patient-qr-codes/generate"] = AdminOnly,
        ["GET api/organisations"] = AdminOnly,
        ["POST api/organisations"] = AdminOnly,
        ["GET api/users"] = AdminOnly,
        ["POST api/users"] = AdminOnly,
        ["GET api/audit"] = AdminOnly,
        ["GET api/metrics"] = AdminOnly,
        ["GET api/admin/users"] = AdminOnly,
        ["PUT api/admin/users/{id:int}"] = AdminOnly,
        ["POST api/admin/users/{id:int}/reset-password"] = AdminOnly,
        ["POST api/admin/users/{id:int}/reactivate"] = AdminOnly,
        ["GET api/admin/patients"] = AdminOnly,
        ["PUT api/admin/patients/{reference}"] = AdminOnly,
        ["GET api/admin/patients/{reference}/details"] = AdminOnly,
        ["PUT api/admin/patients/{reference}/body-parts"] = AdminOnly,
        ["GET api/admin/patient-qr-codes/available"] = AdminOnly,
        ["POST api/admin/patients/{reference}/assign-qr-code"] = AdminOnly,
    };

    private static readonly Dictionary<string, ClaimsPrincipal> Principals = new()
    {
        ["A"] = Principal(TokenTypes.Admin),
        ["L"] = Principal(TokenTypes.Leitstelle),
        ["U"] = Principal(TokenTypes.User),
        ["Q"] = Principal(TokenTypes.Qr),
        ["QL"] = Principal(TokenTypes.Qr, new Claim(TokenTypes.QrLeitstelleClaimType, "true")),
    };

    private static ClaimsPrincipal Principal(string tokenType, params Claim[] extra)
    {
        var claims = new List<Claim> { new("sub", "1"), new(TokenTypes.ClaimType, tokenType) };
        claims.AddRange(extra);
        return new ClaimsPrincipal(new ClaimsIdentity(claims, "test"));
    }

    [Fact]
    public async Task EveryEndpoint_AllowsExactlyTheExpectedLoginTypes()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>();
        var policyProvider = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        var authorization = factory.Services.GetRequiredService<IAuthorizationService>();

        var problems = new List<string>();
        var seen = new HashSet<string>();
        foreach (var endpoint in endpoints)
        {
            var route = endpoint.RoutePattern.RawText?.TrimStart('/') ?? "";
            // SPA fallback (only mapped when a built frontend is present) serves static files.
            if (route.StartsWith("{*")) continue;

            var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? Array.Empty<string>();
            var keys = methods.Count == 0
                ? new List<string> { $"* {route}" }
                : methods.Select(m => $"{m} {route}").ToList();
            foreach (var candidate in keys)
            {
                var key = Expected.ContainsKey(candidate) ? candidate : $"* {route}";
                if (!Expected.TryGetValue(key, out var expected))
                {
                    problems.Add($"Neuer Endpoint ohne Eintrag in der Matrix: \"{candidate}\"");
                    continue;
                }
                seen.Add(key);

                var actual = await AllowedAsync(endpoint, policyProvider, authorization);
                if (actual != expected)
                    problems.Add($"{candidate}: erwartet \"{expected}\", tatsächlich \"{actual}\"");
            }
        }

        foreach (var stale in Expected.Keys.Except(seen))
            problems.Add($"Matrix-Eintrag ohne Endpoint: \"{stale}\"");

        Assert.True(problems.Count == 0, string.Join(Environment.NewLine, problems));
    }

    private static async Task<string> AllowedAsync(
        Endpoint endpoint, IAuthorizationPolicyProvider policyProvider, IAuthorizationService authorization)
    {
        if (endpoint.Metadata.GetMetadata<IAllowAnonymous>() is not null) return Public;
        var policy = await AuthorizationPolicy.CombineAsync(
            policyProvider, endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>());
        if (policy is null) return Public;

        var allowed = new List<string>();
        foreach (var (name, principal) in Principals)
        {
            if ((await authorization.AuthorizeAsync(principal, endpoint, policy)).Succeeded) allowed.Add(name);
        }
        return string.Join(' ', allowed);
    }

    // --- Locked or expired QR codes (HTTP level) ---

    private async Task<QrCodeLogin> CreateQrCodeAsync(Action<QrCodeLogin> configure)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var scene = new OperationScene { Name = $"matrix-{Guid.NewGuid():N}", Active = true };
        db.Add(scene);
        await db.SaveChangesAsync();
        var code = new QrCodeLogin { QrToken = Guid.NewGuid().ToString("N"), EventSceneId = scene.Id };
        configure(code);
        db.Add(code);
        await db.SaveChangesAsync();
        return code;
    }

    private async Task UpdateQrCodeAsync(int id, Action<QrCodeLogin> change)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        change((await db.QrCodeLogins.FindAsync(id))!);
        await db.SaveChangesAsync();
    }

    private HttpClient ClientWithToken(QrCodeLogin code)
    {
        using var scope = factory.Services.CreateScope();
        var token = scope.ServiceProvider.GetRequiredService<TokenService>()
            .IssueQrToken(code.Id, code.EventSceneId, code.ExpiresAt ?? DateTime.UtcNow.AddHours(1), code.IsLeitstelle).Token;
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
        return client;
    }

    [Fact]
    public async Task QrLogin_RejectsRevokedCode()
    {
        var code = await CreateQrCodeAsync(c => c.RevokedAt = DateTime.UtcNow.AddMinutes(-1));
        var login = await factory.CreateClient().PostAsJsonAsync("/api/qr-login", new { qr_code = code.QrToken });
        Assert.Equal(HttpStatusCode.Unauthorized, login.StatusCode);
    }

    [Fact]
    public async Task QrLogin_RejectsExpiredCode()
    {
        var code = await CreateQrCodeAsync(c =>
        {
            c.FirstLogin = DateTime.UtcNow.AddHours(-13);
            c.ExpiresAt = DateTime.UtcNow.AddHours(-1);
        });
        var login = await factory.CreateClient().PostAsJsonAsync("/api/qr-login", new { qr_code = code.QrToken });
        Assert.Equal(HttpStatusCode.Unauthorized, login.StatusCode);
    }

    [Theory]
    [InlineData("gesperrt")]
    [InlineData("abgelaufen")]
    public async Task RunningQrSession_EndsOnTheNextRequest_WhenCodeIsRevokedOrExpires(string change)
    {
        var code = await CreateQrCodeAsync(c =>
        {
            c.FirstLogin = DateTime.UtcNow;
            c.ExpiresAt = DateTime.UtcNow.AddHours(1);
        });
        var client = ClientWithToken(code);
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/api/validate-token", null)).StatusCode);

        await UpdateQrCodeAsync(code.Id, c =>
        {
            if (change == "gesperrt") c.RevokedAt = DateTime.UtcNow;
            else c.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);
        });

        // The still-unexpired JWT is no longer accepted anywhere, including triage functions.
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsync("/api/validate-token", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/operation-scenes")).StatusCode);
    }
}
