import { Global, Module } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { storageConfig } from '../config/config.js'
import { FileStorage } from './file-storage.js'
import { LocalStorage } from './local-storage.js'
import { S3Storage } from './s3-storage.js'

/** `FileStorage` by `STORAGE_DRIVER`: R2 (`s3`) in prod, a folder (`local`) on stands and in tests. */
@Global()
@Module({
    providers: [
        {
            provide: FileStorage,
            inject: [
                storageConfig.KEY,
            ],
            useFactory: (config: ConfigType<typeof storageConfig>) =>
                config.driver === 'local' ? new LocalStorage(config.dir, config.prefix) : new S3Storage(config),
        },
    ],
    exports: [
        FileStorage,
    ],
})
export class StorageModule {}
