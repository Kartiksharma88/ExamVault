import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as grpc from '@grpc/grpc-js';
import type { Contract, Gateway, Identity, Signer } from '@hyperledger/fabric-gateway';
import { CanonicalAuditEvent } from '@examvault/audit-canonical';
import { KeyProvider, KEY_PROVIDER } from '../../crypto/key-provider.interface';

export interface FabricReceipt {
  txId: string;
  blockNumber: bigint;
  status: 'COMMITTED';
}

@Injectable()
export class FabricGatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FabricGatewayService.name);
  private connected = false;
  private simulationMode = false;
  private channelName = 'examvault';
  private chaincodeName = 'audit-registry';

  private grpcClient: grpc.Client | null = null;
  private gateway: Gateway | null = null;
  private contract: Contract | null = null;

  // Fallback for unit tests when FABRIC_PEER_ENDPOINT is not configured
  private simulatedLedger: Map<string, any> = new Map();
  private simulatedCheckpoints: any[] = [];
  private simulatedBlockCounter = 100n;

  constructor(
    private configService: ConfigService,
    @Inject(KEY_PROVIDER) private keyProvider: KeyProvider,
  ) {
    this.channelName = this.configService.get<string>('FABRIC_CHANNEL_NAME') || 'examvault';
    this.chaincodeName = this.configService.get<string>('FABRIC_CHAINCODE_NAME') || 'audit-registry';
  }

  async onModuleInit() {
    await this.initGateway();
  }

  async onModuleDestroy() {
    this.closeGateway();
  }

  private closeGateway() {
    this.connected = false;
    this.contract = null;
    try {
      this.gateway?.close();
    } catch {}
    this.gateway = null;
    try {
      this.grpcClient?.close();
    } catch {}
    this.grpcClient = null;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public isLiveFabric(): boolean {
    return this.connected && !this.simulationMode && this.contract !== null;
  }

  private resolveKeyFile(keyPathOrDir: string): string {
    if (fs.existsSync(keyPathOrDir) && fs.statSync(keyPathOrDir).isDirectory()) {
      const files = fs.readdirSync(keyPathOrDir).filter((f) => !f.startsWith('.'));
      if (files.length === 0) {
        throw new Error(`No private key found in directory: ${keyPathOrDir}`);
      }
      return path.join(keyPathOrDir, files[0]);
    }
    return keyPathOrDir;
  }

  private resolveCertFile(certPathOrDir: string): string {
    if (fs.existsSync(certPathOrDir) && fs.statSync(certPathOrDir).isDirectory()) {
      const files = fs.readdirSync(certPathOrDir).filter((f) => f.endsWith('.pem') || f.endsWith('.crt'));
      if (files.length === 0) {
        throw new Error(`No certificate found in directory: ${certPathOrDir}`);
      }
      return path.join(certPathOrDir, files[0]);
    }
    return certPathOrDir;
  }

  private async initGateway(): Promise<void> {
    const peerEndpoint = this.configService.get<string>('FABRIC_PEER_ENDPOINT');
    if (!peerEndpoint) {
      this.logger.log('FABRIC_PEER_ENDPOINT not set. Running in local simulation mode for unit tests.');
      this.simulationMode = true;
      this.connected = true;
      return;
    }

    this.simulationMode = false;
    const mspId = this.configService.get<string>('FABRIC_MSP_ID') || 'ExamBodyMSP';
    const peerHostAlias =
      this.configService.get<string>('FABRIC_PEER_HOST_ALIAS') || 'peer0.exambody.examvault.local';

    const defaultBase = path.resolve(
      process.cwd(),
      '../../blockchain/organizations/peerOrganizations/exambody.examvault.local',
    );
    const certPath = this.resolveCertFile(
      this.configService.get<string>('FABRIC_CERT_PATH') ||
        path.join(defaultBase, 'users/User1@exambody.examvault.local/msp/signcerts'),
    );
    const keyPath = this.resolveKeyFile(
      this.configService.get<string>('FABRIC_KEY_PATH') ||
        path.join(defaultBase, 'users/User1@exambody.examvault.local/msp/keystore'),
    );
    const tlsCertPath =
      this.configService.get<string>('FABRIC_TLS_CERT_PATH') ||
      path.join(defaultBase, 'peers/peer0.exambody.examvault.local/tls/ca.crt');

    try {
      const [tlsRootCert, credentialsPem, privateKeyPem] = await Promise.all([
        fs.promises.readFile(tlsCertPath),
        fs.promises.readFile(certPath),
        fs.promises.readFile(keyPath),
      ]);

      const tlsCredentials = grpc.credentials.createSsl(tlsRootCert);
      this.grpcClient = new grpc.Client(peerEndpoint, tlsCredentials, {
        'grpc.ssl_target_name_override': peerHostAlias,
      });

      const { connect, signers } = await import('@hyperledger/fabric-gateway');
      const identity: Identity = { mspId, credentials: credentialsPem };
      const privateKey = crypto.createPrivateKey(privateKeyPem);
      const signer: Signer = signers.newPrivateKeySigner(privateKey);

      this.gateway = connect({
        client: this.grpcClient,
        identity,
        signer,
        evaluateOptions: () => ({ deadline: Date.now() + 10_000 }),
        endorseOptions: () => ({ deadline: Date.now() + 15_000 }),
        submitOptions: () => ({ deadline: Date.now() + 15_000 }),
        commitStatusOptions: () => ({ deadline: Date.now() + 60_000 }),
      });

      const network = this.gateway.getNetwork(this.channelName);
      this.contract = network.getContract(this.chaincodeName);
      this.connected = true;
      this.logger.log(
        `Fabric Gateway connected via gRPC (${peerEndpoint}) to channel "${this.channelName}" contract "${this.chaincodeName}"`,
      );
    } catch (err: any) {
      this.closeGateway();
      this.logger.warn(`Fabric Gateway initialization deferred: ${err.message}. Outbox worker will retry.`);
    }
  }

  private async ensureContract(): Promise<Contract> {
    if (!this.contract) {
      await this.initGateway();
    }
    if (!this.contract) {
      throw new Error('Hyperledger Fabric Gateway is not connected');
    }
    return this.contract;
  }

  async submitEvent(event: CanonicalAuditEvent): Promise<FabricReceipt> {
    if (!this.simulationMode) {
      const contract = await this.ensureContract();
      const normalizedEvent: CanonicalAuditEvent = {
        ...event,
        subject_id: event.subject_id || event.event_id,
        metadata_hash:
          event.metadata_hash && /^[a-f0-9]{64}$/.test(event.metadata_hash)
            ? event.metadata_hash
            : crypto.createHash('sha256').update('{}').digest('hex'),
      };
      const commit = await contract.submitAsync('RegisterEvent', {
        arguments: [JSON.stringify(normalizedEvent)],
      });
      const status = await commit.getStatus();
      if (!status.successful) {
        throw new Error(`Fabric transaction ${status.transactionId} failed with code ${status.code}`);
      }
      return {
        txId: status.transactionId,
        blockNumber: status.blockNumber,
        status: 'COMMITTED',
      };
    }

    this.simulatedBlockCounter += 1n;
    const txId = crypto.randomBytes(32).toString('hex');

    const ledgerRecord = {
      eventId: event.event_id,
      eventType: event.event_type,
      eventHash: event.payload_hash,
      schemaVersion: event.schema_version,
      timestampClient: event.timestamp,
      timestampLedger: new Date().toISOString(),
      actorPseudonym: event.actor_pseudonym,
      subjectType: event.subject_type,
      subjectId: event.subject_id,
      versionNo: event.version_no,
      payloadHash: event.payload_hash,
      contentCommitment: event.content_commitment,
      approvalSignature: event.approval_signature,
      metadataHash: event.metadata_hash,
      registeredByMSP: 'ExamBodyMSP',
      registeredByCertId: 'exambody-admin',
      txId,
      blockNumber: this.simulatedBlockCounter,
      endorsements: ['ExamBodyMSP', 'UniversityMSP'],
    };

    const existing = this.simulatedLedger.get(event.event_id);
    if (existing) {
      if (existing.eventHash !== event.payload_hash) {
        throw new Error(`RegisterEvent rejected: duplicate event_id ${event.event_id} with conflicting hash`);
      }
      return {
        txId: existing.txId,
        blockNumber: existing.blockNumber,
        status: 'COMMITTED',
      };
    }

    this.simulatedLedger.set(event.event_id, ledgerRecord);

    return {
      txId,
      blockNumber: this.simulatedBlockCounter,
      status: 'COMMITTED',
    };
  }

  async submitCheckpoint(checkpoint: {
    root: string;
    rangeStart: number;
    rangeEnd: number;
    count: number;
  }): Promise<FabricReceipt> {
    const checkpointId = `chk-${checkpoint.rangeStart}-${checkpoint.rangeEnd}`;

    if (!this.simulationMode) {
      const contract = await this.ensureContract();
      const commit = await contract.submitAsync('RegisterCheckpoint', {
        arguments: [
          checkpointId,
          checkpoint.root,
          String(checkpoint.rangeStart),
          String(checkpoint.rangeEnd),
          String(checkpoint.count),
        ],
      });
      const status = await commit.getStatus();
      if (!status.successful) {
        throw new Error(`Fabric checkpoint tx ${status.transactionId} failed with code ${status.code}`);
      }
      return {
        txId: status.transactionId,
        blockNumber: status.blockNumber,
        status: 'COMMITTED',
      };
    }

    this.simulatedBlockCounter += 1n;
    const txId = crypto.randomBytes(32).toString('hex');

    const record = {
      checkpointId,
      merkleRoot: checkpoint.root,
      rangeStart: checkpoint.rangeStart,
      rangeEnd: checkpoint.rangeEnd,
      count: checkpoint.count,
      timestampLedger: new Date().toISOString(),
      registeredByMSP: 'ExamBodyMSP',
      txId,
      blockNumber: this.simulatedBlockCounter,
      attestations: [
        {
          mspId: 'AuditorMSP',
          certId: 'auditor-peer',
          signature: crypto.randomBytes(64).toString('base64'),
          timestamp: new Date().toISOString(),
        },
      ],
    };

    this.simulatedCheckpoints.push(record);

    return {
      txId,
      blockNumber: this.simulatedBlockCounter,
      status: 'COMMITTED',
    };
  }

  async getEvent(eventId: string): Promise<any> {
    if (!this.simulationMode) {
      const contract = await this.ensureContract();
      try {
        const resultBytes = await contract.evaluateTransaction('GetEvent', eventId);
        const text = Buffer.from(resultBytes).toString('utf8');
        return text ? JSON.parse(text) : null;
      } catch (err: any) {
        if (err?.message?.includes('not found')) return null;
        throw err;
      }
    }
    return this.simulatedLedger.get(eventId) || null;
  }

  async listCheckpoints(): Promise<any[]> {
    if (!this.simulationMode) {
      const contract = await this.ensureContract();
      const resultBytes = await contract.evaluateTransaction('ListCheckpoints');
      const text = Buffer.from(resultBytes).toString('utf8');
      return text ? JSON.parse(text) : [];
    }
    return this.simulatedCheckpoints;
  }

  getSimulatedLedgerSize(): number {
    return this.simulatedLedger.size;
  }

  clearSimulatedLedger(): void {
    this.simulatedLedger.clear();
    this.simulatedCheckpoints = [];
  }
}
