import { Inject, Injectable } from '@nestjs/common';
import { IsNull, Repository } from 'typeorm';
import { BaseService } from '@/common/services/base.service';
import { PaginationService } from '@/core/paginate/paginate.service';

import { CategoriesEntity } from '@/modules/categories/entities/categories.entity';

@Injectable()
export class CategoriesService extends BaseService<CategoriesEntity> {
  override repository = this._repository;
  constructor(
    @Inject('CATEGORIES_REPOSITORY')
    private readonly _repository: Repository<CategoriesEntity>,
    paginateService: PaginationService,
  ) {
    super(paginateService);
  }

  async listAll(
    owner: string,
    options: IPaginationOptions = { page: 1, limit: 10 },
  ) {
    const page = await this.findAll(options, {
      where: {
        owner: { id: owner },
        category: IsNull(),
      },
      relations: {
        owner: true,
        subcategories: true,
      },
    } as never);
    const childIds = page.items.flatMap(category =>
      category.subcategories.map(child => child.id),
    );
    if (childIds.length === 0) return page;

    const eligibleChildren = await this._repository
      .createQueryBuilder('child')
      .select('child.id', 'id')
      .where('child.id IN (:...childIds) AND child.owner = :owner', {
        childIds,
        owner,
      })
      .getRawMany<{ id: string }>();
    const eligibleIds = new Set(eligibleChildren.map(child => child.id));
    for (const category of page.items) {
      category.subcategories = category.subcategories.filter(child =>
        eligibleIds.has(child.id),
      );
    }
    return page;
  }
}
