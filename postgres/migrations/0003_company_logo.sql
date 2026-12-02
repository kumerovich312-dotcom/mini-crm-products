-- Company logo shown at the top of the side menu. Relative media path (<company_id>/branding/<file>).
alter table companies add column if not exists logo_path text
  check (logo_path is null or (length(logo_path) between 1 and 500));
