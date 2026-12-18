import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';
import { ADMISSION_PIPELINES } from '../application-references';

/**
 * Body for PATCH /applications/:id/academic.
 * Ports App/Application::academic — updates the academic/admission fields on the
 * application. The legacy controller force-sets admission_status = 0 (false) on this
 * step; the service now does so only when the university or course actually
 * changes, so an edit of the counsellor, source or intake leaves it alone.
 *
 * The reference ids accept null (@IsOptional passes null through) so an edit can
 * CLEAR a course/specialisation that no longer fits the chosen university —
 * dropping the key would leave the old one on the row.
 */
export class ApplicationAcademicDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  university_id?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  course_id?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  specialisation_id?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number | null;

  /**
   * IN04: the chosen intake (intake.id). Validated against university_course_intake
   * for the effective (university_id, course_id); on success the server stores it
   * and dual-writes session_id from intake.session_id. null clears it.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  intake_id?: number | null;

  /** Admission Pipeline: consultant | client | direct. */
  @IsOptional()
  @IsIn(ADMISSION_PIPELINES, {
    message: 'adm_pipeline must be one of: consultant, client, direct',
  })
  adm_pipeline?: string;

  /** The B2B client (users.id, role 8); null clears. Only with adm_pipeline = client. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  client_id?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pipeline_user?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  source?: string | null;

  /** Student Reference: referring student's users.id. null clears it. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  referred_by?: number | null;

  /** External Reference: external_referee.id. null clears it. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  external_referee_id?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  custom_application_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  abc_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  enrollment_id?: string;
}
