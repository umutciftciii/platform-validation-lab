import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { runNotificationReminders } from "./notification-reminders.js";

/**
 * DP-404 (ADR-034): the scheduled reminder worker of the notification center. Every
 * NOTIFICATION_REMINDER_INTERVAL_SECONDS (default 60; 0 turns it off, e.g. for a one-off tool
 * process) it makes the due task and meeting reminders and settles (marks read) the unread ones
 * that are no longer due. The first round runs shortly after start. Timers are unref'd, a round never
 * overlaps the previous one, and failures are logged without row data. Runs outside any request
 * (infrastructure: the unscoped client, one SECURITY DEFINER call).
 */
@Injectable()
export class NotificationRemindersService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("NotificationReminders");
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;
  private running = false;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  static intervalSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const raw = env["NOTIFICATION_REMINDER_INTERVAL_SECONDS"];
    if (raw === undefined || raw === "") return 60;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return 60;
    // At least every 15 seconds and at most once an hour when on.
    return n === 0 ? 0 : Math.min(3_600, Math.max(15, Math.floor(n)));
  }

  onApplicationBootstrap(): void {
    const seconds = NotificationRemindersService.intervalSeconds();
    if (seconds === 0) return;
    this.first = setTimeout(() => void this.tick(), 5_000);
    this.first.unref();
    this.timer = setInterval(() => void this.tick(), seconds * 1_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const result = await runNotificationReminders(this.prisma);
      if (result && (result.made || result.settled)) {
        this.logger.log(`reminders made ${result.made}, settled ${result.settled}`);
      }
    } catch (error) {
      this.logger.error(`reminder round failed: ${(error as Error).name}`);
    } finally {
      this.running = false;
    }
  }
}
