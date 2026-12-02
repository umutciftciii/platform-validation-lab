import { Module } from "@nestjs/common";
import { AiModule } from "../ai/ai.module.js";
import { IamModule } from "../iam/iam.module.js";
import { TranslationPackagesModule } from "../translation-packages/translation-packages.module.js";
import { AiTranslationController } from "./ai-translation.controller.js";
import { AiTranslationService } from "./ai-translation.service.js";

// ML-ADMIN-C (DP-438): AI translation of missing texts. Imports the AI operation service and the
// translation packages; src/ai itself never imports content modules (ADR-030 D8, ESLint).
@Module({
  imports: [IamModule, AiModule, TranslationPackagesModule],
  controllers: [AiTranslationController],
  providers: [AiTranslationService],
})
export class AiTranslationModule {}
