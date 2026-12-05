import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AdminConsoleModule } from "./admin-console/admin-console.module.js";
import { AiModule } from "./ai/ai.module.js";
import { AiTranslationModule } from "./ai-translation/ai-translation.module.js";
import { CatalogModule } from "./catalog/catalog.module.js";
import { CmsModule } from "./cms/cms.module.js";
import { CrmModule } from "./crm/crm.module.js";
import { HealthController } from "./health/health.controller.js";
import { ApiExceptionFilter } from "./iam/http/api-error.js";
import { IamModule } from "./iam/iam.module.js";
import { LegalModule } from "./legal/legal.module.js";
import { MediaModule } from "./media/media.module.js";
import { MembersModule } from "./iam/member/members.module.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { SeoModule } from "./seo/seo.module.js";
import { TranslationPackagesModule } from "./translation-packages/translation-packages.module.js";

// Modular monolith root. Business modules (CMS, catalog, leads) are added per backlog item.
// Start the API through createApiApp (app.factory.ts): it installs the proxy-key, CSRF and body
// limits in front of every route.
@Module({
  imports: [
    PrismaModule,
    IamModule,
    MembersModule,
    MediaModule,
    CatalogModule,
    CmsModule,
    CrmModule,
    SeoModule,
    TranslationPackagesModule,
    AiModule,
    AiTranslationModule,
    LegalModule,
    AdminConsoleModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule {}
