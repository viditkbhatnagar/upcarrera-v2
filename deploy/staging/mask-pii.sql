-- ============================================================================
-- mask-pii.sql: replace personal data in the TEST database with fakes.
--
-- Run ONLY through deploy/staging/refresh-db.sh, which first sets:
--   @mask_salt      random per run (so fakes can't be reversed by hashing guesses)
--   @unusable_hash  bcrypt hash of a random secret that is thrown away
--
-- Fakes are deterministic within one run: the same real phone/email/ID always
-- becomes the same fake, so a lead, its application and its student still match.
-- Free text (remarks, notes, audit values) becomes '[masked]'.
-- ============================================================================

DELIMITER //

BEGIN NOT ATOMIC
  IF DATABASE() IS NULL OR DATABASE() <> 'lms_upcarrera_staging' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Refusing: mask-pii.sql only runs on lms_upcarrera_staging';
  END IF;
  IF @mask_salt IS NULL OR LENGTH(@mask_salt) < 16 OR @unusable_hash IS NULL OR @unusable_hash NOT LIKE '$2%' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Refusing: @mask_salt / @unusable_hash are not set';
  END IF;
END //

DROP FUNCTION IF EXISTS upc_mask_phone //
CREATE FUNCTION upc_mask_phone(v VARCHAR(255), salt VARCHAR(64)) RETURNS VARCHAR(255) DETERMINISTIC
BEGIN
  DECLARE d VARCHAR(255);
  IF v IS NULL OR TRIM(v) = '' THEN RETURN v; END IF;
  SET d = RIGHT(REGEXP_REPLACE(v, '[^0-9]', ''), 10);
  IF d = '' THEN RETURN v; END IF;
  RETURN CONCAT('9', LPAD(CONV(SUBSTRING(SHA2(CONCAT(salt, d), 256), 1, 8), 16, 10) MOD 1000000000, 9, '0'));
END //

DROP FUNCTION IF EXISTS upc_mask_email //
CREATE FUNCTION upc_mask_email(v VARCHAR(255), salt VARCHAR(64)) RETURNS VARCHAR(255) DETERMINISTIC
BEGIN
  IF v IS NULL OR TRIM(v) = '' THEN RETURN v; END IF;
  RETURN CONCAT('u', SUBSTRING(SHA2(CONCAT(salt, LOWER(TRIM(v))), 256), 1, 12), '@example.invalid');
END //

DROP FUNCTION IF EXISTS upc_mask_code //
CREATE FUNCTION upc_mask_code(prefix VARCHAR(8), v VARCHAR(255), salt VARCHAR(64)) RETURNS VARCHAR(255) DETERMINISTIC
BEGIN
  IF v IS NULL OR TRIM(v) = '' THEN RETURN v; END IF;
  RETURN CONCAT(prefix, UPPER(SUBSTRING(SHA2(CONCAT(salt, prefix, TRIM(v)), 256), 1, 10)));
END //

DROP FUNCTION IF EXISTS upc_mask_text //
CREATE FUNCTION upc_mask_text(v LONGTEXT) RETURNS LONGTEXT DETERMINISTIC
BEGIN
  IF v IS NULL OR TRIM(v) = '' THEN RETURN v; END IF;
  RETURN '[masked]';
END //

DELIMITER ;

-- People: staff, students, consultants, clients (all in users) --------------
UPDATE users u LEFT JOIN user_role r ON r.id = u.role_id SET
  u.name            = CONCAT(COALESCE(NULLIF(TRIM(r.title), ''), 'User'), ' ', u.id),
  u.phone           = upc_mask_phone(u.phone, @mask_salt),
  u.email           = upc_mask_email(u.email, @mask_salt),
  u.username        = IF(u.username IS NULL OR u.username = '', u.username, CONCAT('user', u.id)),
  u.register_number = upc_mask_code('REG', u.register_number, @mask_salt),
  u.password        = @unusable_hash,
  u.prev_password   = NULL,
  u.profile_picture = NULL,
  u.otp             = NULL,
  u.zoom_email      = NULL,
  u.zoom_password   = NULL,
  u.meeting_link    = NULL,
  u.dob             = IF(u.dob IS NULL OR YEAR(u.dob) = 0, u.dob, MAKEDATE(YEAR(u.dob), 1));

-- Leads ----------------------------------------------------------------------
UPDATE leads SET
  title    = IF(title IS NULL OR title = '', title, CONCAT('Lead ', id)),
  phone    = upc_mask_phone(phone, @mask_salt),
  whatsapp = upc_mask_phone(whatsapp, @mask_salt),
  email    = upc_mask_email(email, @mask_salt),
  remarks  = upc_mask_text(remarks),
  address  = IF(address IS NULL OR address = '', address, 'Test address'),
  place    = IF(place IS NULL OR place = '', place, 'Test place');
UPDATE lead_activity SET remarks = upc_mask_text(remarks);
UPDATE lead_upload SET file = IF(file IS NULL OR file = '', file, CONCAT('masked/lead-upload-', id));

-- Applications ---------------------------------------------------------------
UPDATE applications SET
  name             = IF(name IS NULL OR name = '', name, CONCAT('Applicant ', application_id)),
  email            = upc_mask_email(email, @mask_salt),
  phone            = upc_mask_phone(phone, @mask_salt),
  second_phone     = upc_mask_phone(second_phone, @mask_salt),
  whatsapp_no      = upc_mask_phone(whatsapp_no, @mask_salt),
  phone_normalized = upc_mask_phone(phone_normalized, @mask_salt),
  address          = IF(address IS NULL OR address = '', address, 'Test address'),
  cropped_image    = NULL,
  abc_id           = upc_mask_code('ABC', abc_id, @mask_salt),
  enrollment_id    = upc_mask_code('ENR', enrollment_id, @mask_salt),
  remarks          = upc_mask_text(remarks),
  fee_receipt      = IF(fee_receipt IS NULL OR fee_receipt = '', fee_receipt, CONCAT('masked-', application_id)),
  dob              = IF(dob IS NULL OR YEAR(dob) = 0, dob, MAKEDATE(YEAR(dob), 1));

UPDATE application_form SET
  name_on_certificate  = IF(name_on_certificate IS NULL OR name_on_certificate = '', name_on_certificate, CONCAT('Applicant ', application_id)),
  father_guardian_name = IF(father_guardian_name IS NULL OR father_guardian_name = '', father_guardian_name, CONCAT('Parent ', application_id)),
  mother_name          = IF(mother_name IS NULL OR mother_name = '', mother_name, CONCAT('Parent ', application_id)),
  aadhaar_last4        = IF(aadhaar_last4 IS NULL OR aadhaar_last4 = '', aadhaar_last4, '0000'),
  pin_code             = IF(pin_code IS NULL OR pin_code = '', pin_code, '000000'),
  current_employer     = IF(current_employer IS NULL OR current_employer = '', current_employer, 'Test employer'),
  current_designation  = IF(current_designation IS NULL OR current_designation = '', current_designation, 'Test designation'),
  current_location     = IF(current_location IS NULL OR current_location = '', current_location, 'Test city'),
  employment_history   = NULL,
  declaration_ip       = IF(declaration_ip IS NULL OR declaration_ip = '', declaration_ip, '0.0.0.0'),
  summary_pdf_path     = NULL;

UPDATE application_document SET
  file_path     = CONCAT('masked/application-document-', id),
  original_name = IF(original_name IS NULL OR original_name = '', original_name, CONCAT('document-', id));

-- Void every emailed magic link and password-reset code.
UPDATE application_magic_link SET
  token_hash    = SHA2(CONCAT(@mask_salt, 'aml', id), 256),
  sent_to_email = upc_mask_email(sent_to_email, @mask_salt),
  email_error   = upc_mask_text(email_error),
  last_ip       = IF(last_ip IS NULL OR last_ip = '', last_ip, '0.0.0.0'),
  revoked_at    = COALESCE(revoked_at, NOW()),
  revoke_reason = COALESCE(revoke_reason, 'test-site copy');
UPDATE password_reset SET
  otp_hash      = SHA2(CONCAT(@mask_salt, 'pr', id), 256),
  sent_to_email = upc_mask_email(sent_to_email, @mask_salt),
  email_error   = upc_mask_text(email_error),
  last_ip       = IF(last_ip IS NULL OR last_ip = '', last_ip, '0.0.0.0'),
  revoked_at    = COALESCE(revoked_at, NOW());

UPDATE application_payment SET
  txn_ref              = CONCAT('TXN', id),
  txn_ref_norm         = CONCAT('TXN', id),
  txn_ref_active       = IF(txn_ref_active IS NULL, NULL, CONCAT('TXN', id)),
  proof_path           = CONCAT('masked/payment-proof-', id),
  proof_original_name  = IF(proof_original_name IS NULL OR proof_original_name = '', proof_original_name, CONCAT('proof-', id)),
  verify_note          = upc_mask_text(verify_note),
  mismatch_reason      = upc_mask_text(mismatch_reason),
  amount_change_reason = upc_mask_text(amount_change_reason);
UPDATE application_payment_plan SET
  lender_name = IF(lender_name IS NULL OR lender_name = '', lender_name, 'Test lender'),
  loan_notes  = upc_mask_text(loan_notes);
UPDATE application_sa_review SET reason = upc_mask_text(reason);
UPDATE application_stage_log SET reason = upc_mask_text(reason);

-- Students -------------------------------------------------------------------
UPDATE students SET
  enrollment_id      = upc_mask_code('ENR', enrollment_id, @mask_salt),
  address            = IF(address IS NULL OR address = '', address, 'Test address'),
  second_phone       = upc_mask_phone(second_phone, @mask_salt),
  whatsapp_no        = upc_mask_phone(whatsapp_no, @mask_salt),
  abc_id             = upc_mask_code('ABC', abc_id, @mask_salt),
  scholarshipDetails = upc_mask_text(scholarshipDetails),
  dob                = IF(dob IS NULL OR YEAR(dob) = 0, dob, MAKEDATE(YEAR(dob), 1));
UPDATE student_document SET file = IF(file IS NULL OR file = '', file, CONCAT('masked/student-document-', student_document_id));
UPDATE qualification SET certificate = NULL, marksheet = NULL;
UPDATE student_activity SET remarks = upc_mask_text(remarks);
UPDATE student_special_fees SET reason = upc_mask_text(reason);
UPDATE finance SET scholarship_details = upc_mask_text(scholarship_details);

-- Partners, referees ---------------------------------------------------------
UPDATE clients SET
  business_name = IF(business_name IS NULL OR business_name = '', business_name, CONCAT('Client ', client_id)),
  address       = 'Test address',
  whatsapp      = NULL,
  website       = NULL,
  agreement     = NULL;
UPDATE external_referee SET
  name  = CONCAT('Referee ', id),
  email = upc_mask_email(email, @mask_salt),
  phone = upc_mask_phone(phone, @mask_salt);

-- Money notes, activity, logs ------------------------------------------------
UPDATE payment SET remark = upc_mask_text(remark);
UPDATE installments SET remark = upc_mask_text(remark);
UPDATE invoice SET remarks = upc_mask_text(remarks);
UPDATE salary_payment SET remark = upc_mask_text(remark);
UPDATE demo_sessions SET teacher_remarks = upc_mask_text(teacher_remarks), lead_remarks = upc_mask_text(lead_remarks);
UPDATE session_feedback SET details_spoke_with_parents = upc_mask_text(details_spoke_with_parents);
UPDATE notifications SET
  title       = IF(title IS NULL OR title = '', title, CONCAT('Notification ', id)),
  description = upc_mask_text(description);
UPDATE audit_log SET
  old_value = upc_mask_text(old_value),
  new_value = upc_mask_text(new_value),
  reason    = upc_mask_text(reason),
  ip        = IF(ip IS NULL OR ip = '', ip, '0.0.0.0');
UPDATE user_logs SET ip = IF(ip IS NULL OR ip = '', ip, '0.0.0.0');

-- Integration secrets that live in the database: blank them on the test site --
UPDATE settings SET value = '' WHERE item IN ('razorpay_api_key', 'razorpay_api_secret_key', 'payment_upi_qr');
UPDATE settings SET value = 'test@upi' WHERE item = 'payment_upi_id';
UPDATE live_settings SET meeting_id = NULL, meeting_password = NULL, api_client_id = NULL, api_client_secret = NULL;

-- Clean up the helper functions so the schema matches live ------------------
DROP FUNCTION IF EXISTS upc_mask_phone;
DROP FUNCTION IF EXISTS upc_mask_email;
DROP FUNCTION IF EXISTS upc_mask_code;
DROP FUNCTION IF EXISTS upc_mask_text;
