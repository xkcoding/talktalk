import type { Migration } from "../store/migrate.ts";
import {
  Registry,
  type EntityDescriptor,
  type RecordKindDescriptor,
  type EffectRegistration,
  type Executor,
  type RecoveryHook,
} from "../store/registry.ts";

type RegistryCode = "missing_executor" | "duplicate_executor" | "undeclared_effect" | "invalid_phase";

export class RegistryError extends Error {
  readonly code: RegistryCode;
  readonly subject: string;

  constructor(code: RegistryCode, type: string) {
    super(`${code} ${type}`);
    this.code = code;
    this.subject = type;
  }
}

/** Track names here. The store's registry remains authoritative for the actual bindings. */
export class CoreRegistry extends Registry {
  readonly #types = new Set<string>();
  readonly #dedicated = new Set<string>();
  #assembling = false;
  #duplicate?: RegistryError;
  #schemaSealed = false;
  #sealed = false;

  /** During boot, report duplicate bindings alongside other executor check failures. */
  beginAssembly() {
    this.#assembling = true;
  }

  #duplicateExecutor(type: string) {
    const error = new RegistryError("duplicate_executor", type);
    if (!this.#assembling) throw error;
    this.#duplicate ??= error;
  }

  sealSchema() {
    this.#schemaSealed = true;
  }

  override registerMigrations(namespace: string, migrations: readonly Migration[]) {
    if (this.#schemaSealed) throw new RegistryError("invalid_phase", namespace);
    super.registerMigrations(namespace, migrations);
  }

  override registerEntity(descriptor: EntityDescriptor) {
    if (this.#schemaSealed) throw new RegistryError("invalid_phase", descriptor.entity);
    super.registerEntity(descriptor);
  }

  override registerRecordKind(descriptor: RecordKindDescriptor) {
    if (this.#schemaSealed) throw new RegistryError("invalid_phase", descriptor.kind);
    super.registerRecordKind(descriptor);
  }

  #assertOpen(name: string) {
    if (this.#sealed) throw new RegistryError("invalid_phase", name);
  }

  override registerEffect(effect: EffectRegistration) {
    this.#assertOpen(effect.type);
    super.registerEffect(effect);
    this.#types.add(effect.type);
  }

  override registerExecutor(type: string, executor: Executor) {
    this.#assertOpen(type);
    try {
      super.registerExecutor(type, executor);
    } catch (error) {
      if (error instanceof TypeError && super.executor(type)) return this.#duplicateExecutor(type);
      throw error;
    }
    this.#types.add(type);
  }

  registerDedicated(type: string) {
    this.#assertOpen(type);
    if (this.#dedicated.has(type)) return this.#duplicateExecutor(type);
    this.#dedicated.add(type);
    this.#types.add(type);
  }

  override registerRecoveryHook(name: string, order: number, fn: RecoveryHook) {
    this.#assertOpen(name);
    super.registerRecoveryHook(name, order, fn);
  }

  check() {
    this.sealSchema();
    this.#sealed = true;
    if (this.#duplicate) throw this.#duplicate;
    for (const type of this.#types) {
      if (!super.effect(type)) throw new RegistryError("undeclared_effect", type);
      const generic = super.executor(type) !== undefined;
      const dedicated = this.#dedicated.has(type);
      if (generic && dedicated) throw new RegistryError("duplicate_executor", type);
      if (!generic && !dedicated) throw new RegistryError("missing_executor", type);
    }
  }
}
