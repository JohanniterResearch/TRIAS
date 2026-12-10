using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ambulanzsystem.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class GuardLegacySideBodyMarks : Migration
    {
        // Data check only, no schema change. A retired key identifies a card written with the old
        // catalog; the 16 front keys below are drawn on the other side by the 59-region catalog.
        // The lists are frozen on purpose: a migration must not follow later catalog edits.
        private const string Guard = """
            DO $guard$
            DECLARE affected integer;
            BEGIN
                SELECT count(*) INTO affected FROM bodies b
                WHERE jsonb_exists_any(b.body_parts, ARRAY[
                        'gesicht_vorne','auge_links_vorne','auge_rechts_vorne','brust_links_vorne',
                        'brust_rechts_vorne','ellenbogen_links_vorne','ellenbogen_rechts_vorne','bauch_vorne',
                        'becken_vorne','genitalbereich_vorne','nacken_hinten','ruecken_oben_hinten',
                        'ruecken_mitte_hinten','ruecken_unten_hinten','ellenbogen_links_hinten',
                        'ellenbogen_rechts_hinten','gesaess_hinten','kniekehle_links_hinten',
                        'kniekehle_rechts_hinten','ferse_links_hinten','ferse_rechts_hinten'])
                  AND EXISTS (
                        SELECT 1 FROM jsonb_each_text(b.body_parts) part
                        WHERE part.value <> '0' AND part.key IN (
                            'schulter_links_vorne','schulter_rechts_vorne','oberarm_links_vorne',
                            'oberarm_rechts_vorne','unterarm_links_vorne','unterarm_rechts_vorne',
                            'hand_links_vorne','hand_rechts_vorne','oberschenkel_links_vorne',
                            'oberschenkel_rechts_vorne','knie_links_vorne','knie_rechts_vorne',
                            'unterschenkel_links_vorne','unterschenkel_rechts_vorne','fuss_links_vorne',
                            'fuss_rechts_vorne'));
                IF affected > 0 THEN
                    RAISE EXCEPTION 'Upgrade stopped: % body map(s) from the old body-region catalog have a front left/right mark that the new map would draw on the other side. No body map was changed. See docs/pilot/body-regions-59.md.', affected;
                END IF;
            END
            $guard$;
            """;

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql(Guard);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
        }
    }
}
