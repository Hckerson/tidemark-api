import { HttpStatus } from '@nestjs/common';
import { RepoError } from '../errors/repo.error';

export const repoCall = async <T>(
    failure: string,
    run: () => Promise<T>,
): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        if (error instanceof RepoError) throw error;
        throw new RepoError(failure, HttpStatus.INTERNAL_SERVER_ERROR, error);
    }
};
