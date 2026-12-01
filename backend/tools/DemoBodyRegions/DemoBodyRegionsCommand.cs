using System.Text.Json;

namespace Ambulanzsystem.DemoData;

public static class DemoBodyRegionsCommand
{
    public static async Task<int> Main(string[] args)
    {
        try
        {
            if (args.Length != 2 || args[0] is not ("preview" or "apply"))
                throw new ArgumentException("Usage: preview <plan.json> | apply <reviewed-plan.json>. Connection: DEMO_BODY_REGIONS_CONNECTION (localhost only). Never migrates schemas.");
            var connection = Environment.GetEnvironmentVariable("DEMO_BODY_REGIONS_CONNECTION")
                ?? throw new ArgumentException("Set DEMO_BODY_REGIONS_CONNECTION explicitly.");
            var options = new JsonSerializerOptions { WriteIndented = true };
            if (args[0] == "preview")
            {
                var plan = await DemoBodyRegionUpgrade.PreviewAsync(connection);
                var json = JsonSerializer.Serialize(plan, options);
                // Do not overwrite an existing reviewed plan or evidence.
                await using var file = new FileStream(args[1], FileMode.CreateNew);
                await JsonSerializer.SerializeAsync(file, plan, options);
                Console.WriteLine(json);
            }
            else
            {
                var plan = JsonSerializer.Deserialize<DemoRegionPlan>(await File.ReadAllTextAsync(args[1]))!;
                var changed = await DemoBodyRegionUpgrade.ApplyAsync(connection, plan);
                Console.WriteLine($"Updated {changed} seeded demo cards. Audit, receipts and other patients unchanged.");
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
