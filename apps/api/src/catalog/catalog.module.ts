import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { LeadsModule } from "../leads/leads.module.js";
import { MediaModule } from "../media/media.module.js";
import { CatalogController } from "./catalog.controller.js";
import { CatalogService } from "./catalog.service.js";
import { DocumentStampers } from "./document-delivery.js";
import { LEAD_WATERMARK_STAMPER, MEMBER_WATERMARK_STAMPER } from "./watermark.js";
import { MembersModule } from "../iam/member/members.module.js";
import { DocumentsController } from "./documents.controller.js";
import { DocumentsService } from "./documents.service.js";
import { ImagesService } from "./images.service.js";
import { SpecsImagesController } from "./specs-images.controller.js";
import { SpecsService } from "./specs.service.js";
import { PublicCatalogService } from "./public-catalog.service.js";
import { CatalogTranslationsController } from "./translations.controller.js";
import { CatalogTranslationsService } from "./translations.service.js";
import {
  MemberDocumentsController,
  PublicCatalogController,
  WorkflowController,
} from "./workflow.controller.js";
import { WorkflowService } from "./workflow.service.js";
import { GlobalCatalogService } from "./global-catalog.service.js";
import { CrossReferencesController } from "./xrefs.controller.js";
import { CrossReferencesService } from "./xrefs.service.js";
import {
  CatalogPreviewLinkController,
  PublicCatalogPreviewController,
} from "./preview.controller.js";
import { CatalogPreviewService } from "./preview.service.js";
import { ProposalsController } from "./proposals.controller.js";
import { ProposalsService } from "./proposals.service.js";

// Product catalogue administration (PM-1, PM-2), review/publication and public content (PM-3),
// technical documents (PM-5), global brands and cross-references (PM-6), content proposals and
// their company review (DP-171), the company catalogue preview (DP-173).
// Data access goes through IAM's StaffAccessService and PublicSiteService (site-scoped client,
// audit); files through the MediaModule's storage. This module never holds the unscoped Prisma
// client.
@Module({
  imports: [IamModule, MediaModule, LeadsModule, MembersModule],
  controllers: [
    CatalogController,
    SpecsImagesController,
    WorkflowController,
    PublicCatalogController,
    MemberDocumentsController,
    DocumentsController,
    CrossReferencesController,
    ProposalsController,
    CatalogPreviewLinkController,
    PublicCatalogPreviewController,
    CatalogTranslationsController,
  ],
  providers: [
    CatalogService,
    SpecsService,
    ImagesService,
    WorkflowService,
    PublicCatalogService,
    DocumentsService,
    GlobalCatalogService,
    CrossReferencesService,
    ProposalsService,
    CatalogPreviewService,
    CatalogTranslationsService,
    // PM-5: one stamper registry per process; DP-043: the watermark stamper of LEAD_REQUIRED.
    {
      provide: DocumentStampers,
      useFactory: () => {
        const stampers = new DocumentStampers();
        stampers.register("LEAD_REQUIRED", LEAD_WATERMARK_STAMPER);
        // DP-040 (ADR-037 D8): member-only documents, stamped for the member.
        stampers.register("MEMBERS_ONLY", MEMBER_WATERMARK_STAMPER);
        return stampers;
      },
    },
  ],
})
export class CatalogModule {}
