import { describe, expect, it } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

const renamedForeignKeys = [
  { table: schema.approvalCalendarEvents, name: "fk_approval_calendar_events_approval", column: "approval_id", target: schema.operatingRulesApprovals, onDelete: "cascade", notNull: true },
  { table: schema.operatingRulesApprovals, name: "fk_operating_rules_approvals_rule", column: "operating_rule_id", target: schema.committeeOperatingRules, onDelete: "cascade", notNull: true },
  { table: schema.committeeOperatingRulesVersions, name: "fk_committee_operating_rules_versions_rule", column: "operating_rule_id", target: schema.committeeOperatingRules, onDelete: "cascade", notNull: true },
  { table: schema.climateSurveyResponses, name: "fk_climate_survey_responses_survey", column: "survey_id", target: schema.organizationalClimateSurveys, onDelete: undefined, notNull: true },
  { table: schema.committeePositionAcceptances, name: "fk_committee_position_acceptances_member", column: "committee_member_id", target: schema.committeeMembers, onDelete: undefined, notNull: true },
  { table: schema.competencyRegressionAlerts, name: "fk_competency_regression_alerts_competency", column: "competency_id", target: schema.organizationalCompetencies, onDelete: undefined, notNull: true },
  { table: schema.exitInterviewResponses, name: "fk_exit_interview_responses_question", column: "question_id", target: schema.exitInterviewQuestions, onDelete: undefined, notNull: true },
  { table: schema.nom035Policies, name: "fk_nom035_policies_legal_representative", column: "representante_legal_id", target: schema.companyLegalRepresentative, onDelete: undefined, notNull: false },
  { table: schema.nom035PolicyVersions, name: "fk_nom035_policy_versions_legal_representative", column: "representante_legal_id", target: schema.companyLegalRepresentative, onDelete: undefined, notNull: false },
] as const;

describe("nombres de foreign keys del esquema MySQL (sin DB)", () => {
  it("mantiene todas las FK dentro del límite de 64 caracteres y sin nombres duplicados", () => {
    const tables = Object.values(schema).filter((value): value is MySqlTable => is(value, MySqlTable));
    const names = tables.flatMap(table => getTableConfig(table).foreignKeys.map(fk => fk.getName()));

    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(name => name.length > 64)).toEqual([]);
    expect(new Set(names.map(name => name.toLowerCase())).size).toBe(names.length);
  });

  it.each(renamedForeignKeys)("$name conserva referencia, nulabilidad y acciones originales", ({ table, name, column, target, onDelete, notNull }) => {
    const foreignKeys = getTableConfig(table).foreignKeys;
    const matches = foreignKeys.filter(fk => fk.reference().columns.some(value => value.name === column));

    // No debe quedar una FK inline duplicada además de la FK explícita.
    expect(matches).toHaveLength(1);
    const fk = matches[0]!;
    const reference = fk.reference();
    expect(fk.getName()).toBe(name);
    expect(reference.columns.map(value => value.name)).toEqual([column]);
    expect(reference.columns[0]!.notNull).toBe(notNull);
    expect(reference.foreignTable).toBe(target);
    expect(reference.foreignColumns).toEqual([target.id]);
    expect(fk.onDelete).toBe(onDelete);
    expect(fk.onUpdate).toBeUndefined();
  });
});
