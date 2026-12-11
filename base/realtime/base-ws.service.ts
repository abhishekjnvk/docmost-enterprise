import { Injectable, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { PageAccessService } from '../../../core/page/page-access/page-access.service';
import { BASE_INBOUND_EVENTS, getBaseRoomName } from '../../../ws/ws.utils';

@Injectable()
export class BaseWsService {
  private readonly logger = new Logger(BaseWsService.name);
  private server: Server | null = null;
  private readonly subscriptions = new Map<string, Set<string>>();

  constructor(
    private readonly pageRepo: PageRepo,
    private readonly userRepo: UserRepo,
    private readonly pageAccessService: PageAccessService,
  ) {}

  setServer(server: Server): void {
    this.server = server;
  }

  isBaseEvent(data: any): boolean {
    return Boolean(data && typeof data.operation === 'string' && BASE_INBOUND_EVENTS.has(data.operation));
  }

  async handleInbound(client: Socket, data: any): Promise<void> {
    const operation = data?.operation;
    const pageId = data?.pageId;
    if (typeof pageId !== 'string' || !pageId) return;

    if (operation === 'base:subscribe') {
      await this.handleSubscribe(client, pageId);
      return;
    }

    if (operation === 'base:unsubscribe') {
      this.handleUnsubscribe(client, pageId);
    }
  }

  private async handleSubscribe(client: Socket, pageId: string): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const workspaceId = client.data?.workspaceId as string | undefined;
    if (!userId || !workspaceId) return;

    try {
      const [page, user] = await Promise.all([
        this.pageRepo.findById(pageId),
        this.userRepo.findById(userId, workspaceId),
      ]);

      if (!page || page.deletedAt || !page.isBase || !user) return;
      if (page.workspaceId !== workspaceId) return;

      await this.pageAccessService.validateCanView(page, user);

      const room = getBaseRoomName(pageId);
      await client.join(room);

      const clientSet = this.subscriptions.get(pageId) ?? new Set<string>();
      clientSet.add(client.id);
      this.subscriptions.set(pageId, clientSet);

      client.emit('message', {
        operation: 'base:subscribed',
        pageId,
        schemaVersion: page.baseSchemaVersion ?? 0,
      });
    } catch (err: any) {
      this.logger.debug(`Failed base:subscribe for ${pageId}: ${err?.message ?? err}`);
    }
  }

  private handleUnsubscribe(client: Socket, pageId: string): void {
    void client.leave(getBaseRoomName(pageId));
    const clientSet = this.subscriptions.get(pageId);
    if (clientSet) {
      clientSet.delete(client.id);
      if (clientSet.size === 0) {
        this.subscriptions.delete(pageId);
      }
    }
  }

  async handleDisconnect(client: Socket): Promise<void> {
    for (const [pageId, clientSet] of this.subscriptions.entries()) {
      clientSet.delete(client.id);
      if (clientSet.size === 0) {
        this.subscriptions.delete(pageId);
      }
    }
  }

  async removeUsersFromSpaceBases(
    userIds: string[],
    spaceId: string,
  ): Promise<void> {
    if (!this.server || userIds.length === 0) return;
    await this.removeSpaceSubscribersWithoutAccess(spaceId);
  }

  async removeSubscribersWithoutAccess(pageIds: string[]): Promise<void> {
    if (!this.server || pageIds.length === 0) return;
    for (const pageId of pageIds) {
      const room = getBaseRoomName(pageId);
      const sockets = await this.server.in(room).fetchSockets();
      if (sockets.length === 0) continue;

      const page = await this.pageRepo.findById(pageId);
      if (!page || page.deletedAt) {
        this.server.in(room).socketsLeave(room);
        continue;
      }

      for (const sock of sockets) {
        const userId = sock.data?.userId as string | undefined;
        const workspaceId = sock.data?.workspaceId as string | undefined;
        if (!userId || !workspaceId) {
          sock.leave(room);
          continue;
        }
        try {
          const user = await this.userRepo.findById(userId, workspaceId);
          if (!user) {
            sock.leave(room);
            continue;
          }
          await this.pageAccessService.validateCanView(page, user);
        } catch {
          sock.leave(room);
        }
      }
    }
  }

  async removeSpaceSubscribersWithoutAccess(spaceId: string): Promise<void> {
    if (!this.server) return;
    const subscribedPageIds = Array.from(this.subscriptions.keys());
    if (subscribedPageIds.length === 0) return;

    const matchingPageIds: string[] = [];
    for (const pageId of subscribedPageIds) {
      const page = await this.pageRepo.findById(pageId);
      if (page?.spaceId === spaceId) {
        matchingPageIds.push(pageId);
      }
    }
    await this.removeSubscribersWithoutAccess(matchingPageIds);
  }

  emitToBase(pageId: string, payload: Record<string, unknown>): void {
    if (!this.server) return;
    this.server.to(getBaseRoomName(pageId)).emit('message', payload);
  }
}
