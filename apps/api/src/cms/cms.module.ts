import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { MediaModule } from "../media/media.module.js";
import { CmsController, PublicCmsController } from "./cms.controller.js";
import { CmsService } from "./cms.service.js";
import { CmsMediaController, PublicCmsMediaController } from "./media.controller.js";
import { CmsMediaService } from "./media.service.js";
import { PublicCmsService } from "./public-cms.service.js";

// CMS pages of the public sites (S1/S2: DP-015, DP-017, DP-134; ADR-020). Data access goes through IAM's
// StaffAccessService (site-scoped client, audit); this module never holds the unscoped Prisma
// client. DP-016 (ADR-036): the media library's files go through the MediaModule's storage.
@Module({
  imports: [IamModule, MediaModule],
  controllers: [CmsController, PublicCmsController, CmsMediaController, PublicCmsMediaController],
  providers: [CmsService, PublicCmsService, CmsMediaService],
})
export class CmsModule {}
