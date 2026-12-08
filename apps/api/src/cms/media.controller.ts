/**
 * DP-016 (ADR-036): routes of the CMS media library. Admin routes live under /api/v1/admin/cms
 * (only the admin proxy key reaches them; every handler authorises inside the service). Changes
 * use POST, the method the admin proxy forwards; the upload is a PUT with a raw image body
 * (security.middleware.ts). The public route serves an item's file to its own site only.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CmsMediaListResponse, CmsMediaResponse } from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { inlineDisposition } from "../catalog/images.service.js";
import { CmsMediaService } from "./media.service.js";

@Controller("api/v1/admin/cms")
export class CmsMediaController {
  constructor(@Inject(CmsMediaService) private readonly media: CmsMediaService) {}

  @Get("sites/:siteId/media")
  list(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CmsMediaListResponse> {
    // UX-SCALE-3 (DP-506): `page` or `pageSize` asks for one page of the library.
    if (query["page"] !== undefined || query["pageSize"] !== undefined) {
      return this.media.listPaged(ctx, siteId, query);
    }
    return this.media.list(ctx, siteId, query["kind"]);
  }

  @Put("sites/:siteId/media")
  @HttpCode(201)
  async upload(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Req() req: IncomingMessage,
  ) {
    try {
      return await this.media.upload(ctx, siteId, req);
    } catch (e) {
      // Refused before the body was read (auth, limits): drain it so the socket is freed.
      if (!req.readableEnded) req.resume();
      throw e;
    }
  }

  @Get("media/:id")
  get(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CmsMediaResponse> {
    return this.media.get(ctx, id);
  }

  @Get("media/:id/files/:variant")
  async file(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Param("variant") variant: string,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const out = await this.media.file(ctx, id, variant);
    res.statusCode = 200;
    res.setHeader("Content-Type", out.contentType);
    res.setHeader("Content-Length", String(out.data.length));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", inlineDisposition(out.filename));
    res.setHeader("Cache-Control", "private, no-store");
    res.end(out.data);
  }

  @Post("media/:id")
  @HttpCode(200)
  update(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CmsMediaResponse> {
    return this.media.update(ctx, id, body);
  }

  @Post("media/:id/delete")
  @HttpCode(200)
  remove(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<{ deleted: true }> {
    return this.media.remove(ctx, id, body);
  }
}

/** Public file headers; the cache policy differs between live files and previews. */
function sendFile(
  res: ServerResponse,
  out: { data: Buffer; contentType: string },
  file: string,
  cacheControl: string,
): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", out.contentType);
  res.setHeader("Content-Length", String(out.data.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${file.replace(/[^\w.-]/g, "_")}"`);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  res.end(out.data);
}

/**
 * The served file of a library item, under its public address on its own site, while live
 * content uses it (DP-452); and inside a signed preview of the site.
 */
@Controller("api/v1/public/cms/media")
export class PublicCmsMediaController {
  constructor(@Inject(CmsMediaService) private readonly media: CmsMediaService) {}

  @Get(":id/:file")
  async file(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Param("file") file: string,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const out = await this.media.publicFile(ctx, id, file);
    // DP-452: a file stops being public when its page is taken back; shared caches keep it for
    // at most a minute (a new version is a new item with its own address, DP-456).
    sendFile(res, out, file, "public, max-age=60, must-revalidate");
  }

  @Get("preview/:token/:id/:file")
  async preview(
    @Ctx() ctx: RequestContext,
    @Param("token") token: string,
    @Param("id") id: string,
    @Param("file") file: string,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const out = await this.media.previewFile(ctx, token, id, file);
    sendFile(res, out, file, "private, no-store");
  }
}
