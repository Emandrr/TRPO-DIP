using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SaEkg.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddEcgMarks : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ecg_marks",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    record_id = table.Column<Guid>(type: "uuid", nullable: false),
                    author_id = table.Column<Guid>(type: "uuid", nullable: false),
                    start_offset_ms = table.Column<long>(type: "bigint", nullable: false),
                    end_offset_ms = table.Column<long>(type: "bigint", nullable: false),
                    label = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: false),
                    note = table.Column<string>(type: "character varying(400)", maxLength: 400, nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_ecg_marks", x => x.id);
                    table.CheckConstraint("ck_ecg_marks_range", "end_offset_ms > start_offset_ms AND start_offset_ms >= 0");
                    table.ForeignKey(
                        name: "fk_ecg_marks_ecg_records_record_id",
                        column: x => x.record_id,
                        principalTable: "ecg_records",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "fk_ecg_marks_users_author_id",
                        column: x => x.author_id,
                        principalTable: "users",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_ecg_marks_author_id",
                table: "ecg_marks",
                column: "author_id");

            migrationBuilder.CreateIndex(
                name: "ix_ecg_marks_record_id_start_offset_ms",
                table: "ecg_marks",
                columns: new[] { "record_id", "start_offset_ms" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ecg_marks");
        }
    }
}
