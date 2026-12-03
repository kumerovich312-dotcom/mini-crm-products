-- Stage 7, fixes of 0017:
--   * a scheme without a percent failed its check: (null = 'point') is not distinct from false is false;
--   * a deduction for a shift shortage needs no comment: the shift says what it is for.

alter table salary_schemes drop constraint salary_schemes_percent_parts;
alter table salary_schemes add constraint salary_schemes_percent_parts check (
  (percent is null) = (percent_base is null)
  and (percent is null) = (percent_category_id is null)
  and coalesce(percent_base = 'point', false) = (percent_point_id is not null)
);

alter table payroll_lines drop constraint payroll_lines_reason;
alter table payroll_lines add constraint payroll_lines_reason check (
  kind not in ('fine', 'correction') or comment is not null or shift_id is not null
);
